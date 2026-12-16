// Command enderite-daemon is the per-node agent controlled by the Enderite API.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"github.com/xii69/enderite/daemon/internal/auth"
	"github.com/xii69/enderite/daemon/internal/backup"
	"github.com/xii69/enderite/daemon/internal/config"
	"github.com/xii69/enderite/daemon/internal/dbsvc"
	"github.com/xii69/enderite/daemon/internal/docker"
	"github.com/xii69/enderite/daemon/internal/jobs"
	"github.com/xii69/enderite/daemon/internal/quota"
	"github.com/xii69/enderite/daemon/internal/selfupdate"
	"github.com/xii69/enderite/daemon/internal/server"
	"github.com/xii69/enderite/daemon/internal/servers"
	"github.com/xii69/enderite/daemon/internal/sftpd"
	"github.com/xii69/enderite/daemon/internal/storage"
	"github.com/xii69/enderite/daemon/internal/system"
	"github.com/xii69/enderite/daemon/internal/tlsutil"
)

// Version is injected at build time: -ldflags "-X main.version=1.2.3".
var version = "1.0.0-dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "quotad" {
		os.Exit(runQuotad(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "quota-ping" {
		os.Exit(runQuotaPing(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "enroll" {
		os.Exit(runEnroll(os.Args[2:]))
	}
	cfgPath := flag.String("config", "/etc/enderite/daemon.json", "path to daemon config")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println(version)
		return
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		log.Fatalf("enderite-daemon: %v", err)
	}

	secretFile := filepath.Join(cfg.DataRoot, "secret.json")
	if sec, ok := loadRotatedSecret(secretFile, cfg.NodeID); ok {
		cfg.Secret = sec // a secret rotated through the panel lives next to the data, where the daemon user can write
	}
	var upd *selfupdate.Updater
	if cfg.SelfUpdate {
		exe, err := os.Executable()
		if err == nil {
			exe, err = filepath.EvalSymlinks(exe)
		}
		if err != nil {
			log.Fatalf("self-update: cannot locate the daemon binary: %v", err)
		}
		keys, kerr := selfupdate.LoadKeys(cfg.ReleaseKeysDir)
		if kerr != nil {
			log.Printf("self-update: no usable release keys in %s (%v): updates will be refused", cfg.ReleaseKeysDir, kerr)
		}
		upd = &selfupdate.Updater{Exe: exe, Keys: keys, Version: version, Arch: runtime.GOARCH}
		act, uerr := upd.StartupCheck()
		if uerr != nil {
			log.Printf("self-update: %v", uerr)
		}
		if act != "" {
			log.Printf("self-update: %s the daemon binary, restarting into it", act)
			if err := syscall.Exec(exe, os.Args, os.Environ()); err != nil {
				log.Fatalf("self-update: re-exec failed: %v", err)
			}
		}
	}

	rootCtx, cancelRoot := context.WithCancel(context.Background())
	defer cancelRoot()
	dk := docker.New(cfg.DockerSocket)
	user := cfg.ContainerUser
	if user == "" {
		user = servers.DefaultContainerUser()
	}
	if err := os.MkdirAll(filepath.Join(cfg.DataRoot, "servers"), 0o750); err != nil {
		log.Fatalf("data root: %v", err)
	}
	jobStore := jobs.NewStore()
	mgr := servers.NewManager(cfg.DataRoot, cfg.NodeID, user, dk)
	var backupQuota quota.Quotaer
	if cfg.Quota == "loop" {
		qc := &quota.Client{Socket: cfg.QuotaSocket}
		mgr.Quota, backupQuota = qc, qc
		pctx, pcancel := context.WithTimeout(rootCtx, 3*time.Second)
		if err := qc.Ping(pctx); err != nil {
			log.Printf("WARNING: hard disk quota is enabled but the quota service is not reachable; servers cannot be created or started until it is: %v", err)
		} else {
			log.Printf("hard disk quota enabled (quota service at %s)", cfg.QuotaSocket)
			// Covers a quota service that kept running while disks were unmounted (it also does this when it starts).
			if err := qc.MountAll(pctx); err != nil {
				log.Printf("WARNING: not every server disk could be mounted: %v", err)
			}
		}
		pcancel()
	}
	go mgr.Supervise(rootCtx)
	sftpStore, err := sftpd.OpenStore(filepath.Join(cfg.DataRoot, "sftp", "accounts.json"))
	if err != nil {
		log.Fatalf("sftp accounts: %v", err)
	}
	var sftpSvc *sftpd.Service
	if cfg.SFTPListen != "" {
		sftpSvc = startSFTP(cfg, mgr, sftpStore)
	}
	authn := auth.New(cfg.NodeID, cfg.Secret)
	srv := &http.Server{
		Addr: cfg.Listen,
		Handler: server.New(server.Deps{
			Ctx: rootCtx, Auth: authn, System: system.NewCollector(cfg.DataRoot, version),
			Docker: dk, Servers: mgr, Services: &dbsvc.Manager{Root: cfg.DataRoot, NodeID: cfg.NodeID, User: user, Docker: dk, Jobs: jobStore}, Jobs: jobStore,
			Backups: &backup.Service{Root: cfg.DataRoot, User: user, Jobs: jobStore, Quota: backupQuota},
			SFTP:    sftpSvc, SFTPStore: sftpStore, Storage: storage.NewScanner(cfg.DataRoot),
			Installer: &servers.Installer{
				Root: cfg.DataRoot, Docker: dk, Jobs: jobStore, User: user, AllowHTTP: cfg.AllowInsecureDownloads, JavaBaseOverride: cfg.JavaBaseOverride,
				AllowedHosts: append(append([]string{}, servers.DefaultDownloadHosts...), cfg.ExtraDownloadHosts...),
				PluginHosts:  servers.DefaultPluginHosts,
				ModpackHosts: append(append([]string{}, servers.DefaultModpackHosts...), cfg.ExtraDownloadHosts...),
			},
			Version: version, NodeID: cfg.NodeID, Updater: upd, OnStaged: func() { restartForUpdate(upd) },
			SetSecret: func(sec string) error {
				if err := saveRotatedSecret(secretFile, cfg.NodeID, sec); err != nil {
					return err
				}
				authn.SetSecret(sec)
				return nil
			},
		}),
		// Streamed jar uploads can be large; header/idle timeouts still bound slow clients.
		ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Minute, WriteTimeout: 10 * time.Minute, IdleTimeout: 120 * time.Second,
		MaxHeaderBytes: 16 << 10,
	}

	ln, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		log.Fatalf("listen: %v", err)
	}
	if cfg.TLS {
		certFile, keyFile := cfg.CertFile, cfg.KeyFile
		if certFile == "" {
			dir := filepath.Dir(*cfgPath)
			certFile, keyFile = filepath.Join(dir, "daemon.crt"), filepath.Join(dir, "daemon.key")
		}
		host, _, _ := net.SplitHostPort(cfg.Listen)
		hosts := []string{"localhost", "127.0.0.1"}
		if h, err := os.Hostname(); err == nil {
			hosts = append(hosts, h)
		}
		if host != "" && host != "0.0.0.0" && host != "::" {
			hosts = append(hosts, host)
		}
		cert, err := tlsutil.LoadOrCreate(certFile, keyFile, hosts)
		if err != nil {
			log.Fatalf("tls: %v", err)
		}
		fp, _ := tlsutil.Fingerprint(cert)
		log.Printf("TLS enabled. Certificate SHA-256 fingerprint (pin this in the panel): %s", fp)
		ln = tls.NewListener(ln, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	} else {
		log.Printf("WARNING: TLS disabled; only acceptable on loopback or a trusted private network")
	}

	go func() {
		log.Printf("enderite-daemon %s listening on %s (node %s)", version, cfg.Listen, cfg.NodeID)
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("serve: %v", err)
		}
	}()

	if upd != nil {
		// A swapped-in binary is only kept once it has stayed up and could reach Docker for a while.
		go func() {
			time.Sleep(30 * time.Second)
			ctx, cancel := context.WithTimeout(rootCtx, 10*time.Second)
			defer cancel()
			if _, err := dk.Version(ctx); err != nil {
				log.Printf("self-update: Docker is not reachable, the new version is not confirmed yet: %v", err)
				return
			}
			if err := upd.Confirm(); err != nil {
				log.Printf("self-update: confirm: %v", err)
			}
		}()
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cancelRoot()
	if sftpSvc != nil {
		sftpSvc.Close(ctx)
	}
	_ = srv.Shutdown(ctx)
}

// startSFTP brings up the built-in SFTP service. A failure is logged and leaves SFTP off: it must never keep the
// daemon (and with it every server on the node) from starting.
func startSFTP(cfg *config.Config, mgr *servers.Manager, store *sftpd.Store) *sftpd.Service {
	dir := filepath.Join(cfg.DataRoot, "sftp")
	key, err := sftpd.LoadOrCreateHostKey(filepath.Join(dir, "host_ed25519.pem"))
	if err != nil {
		log.Printf("ERROR: SFTP is off: host key: %v", err)
		return nil
	}
	ln, err := net.Listen("tcp", cfg.SFTPListen)
	if err != nil {
		log.Printf("ERROR: SFTP is off: cannot listen on %s: %v", cfg.SFTPListen, err)
		return nil
	}
	svc := &sftpd.Service{Store: store, Backend: servers.SFTPBackend{M: mgr}, HostKey: key, Logf: log.Printf, FailDelay: 800 * time.Millisecond}
	go func() {
		if err := svc.Serve(ln); err != nil {
			log.Printf("ERROR: SFTP stopped: %v", err)
		}
	}()
	log.Printf("SFTP listening on %s, host key %s", ln.Addr(), sftpd.Fingerprint(key.Public().(ed25519.PublicKey)))
	return svc
}

// restartForUpdate swaps in the staged binary and re-executes it in place. Containers are managed by Docker and keep running.
func restartForUpdate(u *selfupdate.Updater) {
	if u == nil {
		return
	}
	act, err := u.StartupCheck()
	if err != nil || act != "swapped" {
		log.Printf("self-update: not restarting (action %q, error %v)", act, err)
		return
	}
	log.Printf("self-update: restarting into the new binary")
	if err := syscall.Exec(u.Exe, os.Args, os.Environ()); err != nil {
		log.Fatalf("self-update: re-exec failed: %v", err)
	}
}
