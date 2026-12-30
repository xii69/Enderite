// Package server wires the daemon's HTTP API.
package server

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/xii69/enderite/daemon/internal/auth"
	"github.com/xii69/enderite/daemon/internal/backup"
	"github.com/xii69/enderite/daemon/internal/dbsvc"
	"github.com/xii69/enderite/daemon/internal/docker"
	"github.com/xii69/enderite/daemon/internal/jobs"
	"github.com/xii69/enderite/daemon/internal/s3"
	"github.com/xii69/enderite/daemon/internal/selfupdate"
	"github.com/xii69/enderite/daemon/internal/servers"
	"github.com/xii69/enderite/daemon/internal/sftpd"
	"github.com/xii69/enderite/daemon/internal/storage"
	"github.com/xii69/enderite/daemon/internal/system"
)

const ProtocolVersion = 26 // 26: GET files/content returns sha256 and takes offset/length, PUT files/content takes expectedSha256 (409 when the file changed); POST command takes waitMs and returns the lines printed meanwhile; GET /v1/servers/{id}/logs/files and /logs/files/{name}, GET files/grep; copies kept before an upload, extraction or deletion replaces files ("keep", an id chosen by the panel) with GET /v1/servers/{id}/copies, GET and DELETE copies/{copy} and POST copies/{copy}/restore. 25: a server folder whose disk image is not mounted is refused (409) for files, SFTP, uploads, installs, plugins, modpacks, the shell and new backups, and status reports diskDetached. 24: Spec.maxConnections for MariaDB containers (PUT /v1/services/{id}; 0 = MariaDB's own default, 10-10000 otherwise; older daemons reject the unknown field). 23: DELETE /v1/storage/backups/{id} (remove the backups of a server that no longer exists). 22: storage analysis (GET /v1/storage, POST /v1/storage/scan, POST /v1/storage/docker/prune). 21: built-in SFTP (GET /v1/sftp, GET/PUT/DELETE /v1/servers/{id}/sftp; the node serves SFTP only when "sftpListen" is set, the panel pushes a PBKDF2 verifier per server, never the password). 20: POST /v1/servers/{id}/plugins/inspect (checksums and descriptor of jars in plugins/ or mods/), so the panel can recognise installed jars in repositories. 19: console history of the previous run (beforeRun) and the last N lines of the current run (runTail), for the panel's configurable console history. 18: Spec.readyPattern (the console line that means "ready"), and the ready state is remembered for the whole run instead of read from the last 300 log lines. 17: Spec.app (a plain Java program may be given --port, --host and similar options after the jar). 16: POST /v1/servers/{id}/shell (one command in the server folder, in a throw-away container; a job whose log is the output and whose detail is {exitCode,timedOut,truncated}). 15: import inbox (GET /v1/import, POST /v1/import/inspect, DELETE /v1/import/{name}, POST /v1/servers/{id}/files/import) and extract "strip". 14: GET /v1/servers/{id}/disk (disk use by folder). 13: Spec.fonts (image with fontconfig/fonts built on the node), the ensure answer reports {fonts, warning}. 12: 12: Spec.tmpMb (size of /tmp), /tmp can execute native libraries, memory breakdown in the stats (anonBytes, fileBytes, shmemBytes, kernelBytes). 11: GET /v1/servers/{id}/listening (ports the running server has open). 10: file-manager zip/extract/copy jobs and streamed zip downloads (/v1/servers/{id}/files/{zip,extract,copy}). 9: database containers (/v1/services: MariaDB, Redis). 8: managed Java runtimes (GET/PUT/DELETE /v1/java), Spec.javaRuntime, program arguments after the jar. 7: mod loader installs (install kind "installer", argument-file launch), mods/ plugin dir, modpack job, backup upload (server transfer), quotad hard disk limits. 6: signed daemon self-update (PUT /v1/update/daemon), secret rotation (POST /v1/secret)

type Deps struct {
	Ctx       context.Context // cancelled on shutdown; install jobs derive from it
	Auth      *auth.Authenticator
	System    *system.Collector
	Docker    *docker.Client
	Servers   *servers.Manager
	Services  *dbsvc.Manager
	Installer *servers.Installer
	Backups   *backup.Service
	Jobs      *jobs.Store
	// SFTP is nil when the node does not serve SFTP ("sftpListen" unset). SFTPStore holds the accounts either way.
	SFTP      *sftpd.Service
	SFTPStore *sftpd.Store
	// Storage measures disk use (GET /v1/storage); nil disables the endpoints.
	Storage *storage.Scanner
	Version string
	NodeID  string
	// Updater is nil when self-update is disabled on this node. OnStaged is called after a staged update was acknowledged.
	Updater  *selfupdate.Updater
	OnStaged func()
	// SetSecret persists a rotated secret and starts using it. Nil disables rotation through the API.
	SetSecret func(secret string) error
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, err error) {
	code := http.StatusBadRequest
	switch {
	case errors.Is(err, servers.ErrNotFound), errors.Is(err, docker.ErrNotFound):
		code = http.StatusNotFound
	case errors.Is(err, servers.ErrConflict), errors.Is(err, servers.ErrImageMissing), errors.Is(err, servers.ErrDiskFull):
		code = http.StatusConflict
	case errors.Is(err, servers.ErrTooLarge):
		code = http.StatusRequestEntityTooLarge
	case errors.Is(err, context.DeadlineExceeded):
		code = http.StatusGatewayTimeout
	}
	if code >= 500 {
		log.Printf("request failed: %v", err)
	}
	writeJSON(w, code, map[string]string{"error": err.Error()})
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, auth.MaxBodySize))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("invalid request body: %w", err)
	}
	return nil
}

func validID(w http.ResponseWriter, id string) bool {
	if !servers.ValidID(id) {
		writeJSON(w, 400, map[string]string{"error": "invalid server id"})
		return false
	}
	return true
}

func New(d Deps) http.Handler {
	mux := http.NewServeMux()

	// ── signed self-update ──
	// Body: the new daemon binary (streamed, signed body hash). Headers: the signed release manifest and its detached signature.
	// The daemon verifies both itself against the keys in its own key directory; the panel is not trusted for this.
	mux.HandleFunc("PUT /v1/update/daemon", func(w http.ResponseWriter, r *http.Request) {
		if d.Updater == nil {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "self-update is disabled on this node (set \"selfUpdate\": true in daemon.json and make the binary's directory writable by the daemon user)"})
			return
		}
		hb := auth.BodyFrom(r)
		manifest, err := base64.StdEncoding.DecodeString(r.Header.Get("X-Enderite-Manifest"))
		sig := r.Header.Get("X-Enderite-Manifest-Sig")
		if hb == nil || err != nil || len(manifest) == 0 || sig == "" {
			fail(w, errors.New("a streamed upload with X-Enderite-Manifest and X-Enderite-Manifest-Sig is required"))
			return
		}
		m, err := d.Updater.Stage(manifest, sig, hb)
		if err == nil {
			if cerr := hb.Check(); cerr != nil {
				_ = os.Remove(d.Updater.Exe + ".new")
				_ = os.Remove(d.Updater.Exe + ".update.json")
				err = cerr
			}
		}
		if err != nil {
			writeJSON(w, http.StatusUnprocessableEntity, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]any{"version": m.Version, "restarting": true})
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		if d.OnStaged != nil {
			go func() { time.Sleep(500 * time.Millisecond); d.OnStaged() }()
		}
	})
	// Secret rotation: signed with the current secret; the new one is persisted before it is used.
	mux.HandleFunc("POST /v1/secret", func(w http.ResponseWriter, r *http.Request) {
		if d.SetSecret == nil {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "secret rotation is not available on this daemon"})
			return
		}
		var body struct {
			Secret string `json:"secret"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil || len(body.Secret) < 32 || len(body.Secret) > 256 || strings.ContainsAny(body.Secret, " \t\r\n") {
			fail(w, errors.New("secret must be 32-256 characters without whitespace"))
			return
		}
		if err := d.SetSecret(body.Secret); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "could not persist the new secret: " + err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{"rotated": true})
	})
	mux.HandleFunc("GET /v1/update/status", func(w http.ResponseWriter, r *http.Request) {
		if d.Updater == nil {
			writeJSON(w, 200, map[string]any{"selfUpdate": false, "version": d.Version})
			return
		}
		st, _ := d.Updater.ReadState()
		writeJSON(w, 200, map[string]any{"selfUpdate": true, "version": d.Version, "state": st})
	})

	// ── built-in SFTP ──
	mux.HandleFunc("GET /v1/sftp", func(w http.ResponseWriter, r *http.Request) {
		out := map[string]any{"listening": false, "port": 0, "hostKeyFingerprint": ""}
		if d.SFTP != nil && d.SFTP.Addr() != "" {
			out["listening"] = true
			if _, p, err := net.SplitHostPort(d.SFTP.Addr()); err == nil {
				port, _ := strconv.Atoi(p)
				out["port"] = port
			}
			out["hostKeyFingerprint"] = sftpd.Fingerprint(d.SFTP.HostKey.Public().(ed25519.PublicKey))
		}
		writeJSON(w, 200, out)
	})
	mux.HandleFunc("GET /v1/servers/{id}/sftp", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		out := map[string]any{"configured": false}
		if d.SFTPStore != nil {
			if c, ok := d.SFTPStore.Get(id); ok {
				out = map[string]any{"configured": true, "username": c.Username, "readOnly": c.ReadOnly, "lastLoginAt": c.LastLogin, "lastLoginIp": c.LastIP}
			}
		}
		writeJSON(w, 200, out)
	})
	mux.HandleFunc("PUT /v1/servers/{id}/sftp", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if d.SFTP == nil || d.SFTPStore == nil || d.SFTP.Addr() == "" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "this node does not serve SFTP (set \"sftpListen\" in daemon.json and restart the daemon)"})
			return
		}
		var body sftpd.Credential
		if err := decode(r, &body); err != nil {
			fail(w, err)
			return
		}
		body.ServerID, body.LastLogin, body.LastIP = id, "", ""
		if err := d.SFTPStore.Put(body); err != nil {
			if errors.Is(err, sftpd.ErrUsernameTaken) {
				writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
				return
			}
			if errors.Is(err, sftpd.ErrBadCredential) {
				fail(w, err)
				return
			}
			log.Printf("sftp: saving the account of %s: %v", id, err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not save the SFTP account"})
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("DELETE /v1/servers/{id}/sftp", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if d.SFTPStore != nil {
			if err := d.SFTPStore.Delete(id); err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not remove the SFTP account"})
				return
			}
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})

	mux.HandleFunc("GET /v1/storage", func(w http.ResponseWriter, r *http.Request) {
		if d.Storage == nil {
			writeJSON(w, 404, map[string]string{"error": "storage analysis is not enabled on this node"})
			return
		}
		out := map[string]any{"dataRoot": d.Storage.Root, "filesystems": storage.Filesystems(d.Storage.Root), "scan": d.Storage.Snapshot()}
		ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
		defer cancel()
		if du, err := d.Docker.DiskUsage(ctx); err == nil {
			out["docker"] = du
		} else {
			out["dockerError"] = "Docker did not answer: " + err.Error()
		}
		writeJSON(w, 200, out)
	})

	mux.HandleFunc("POST /v1/storage/scan", func(w http.ResponseWriter, r *http.Request) {
		if d.Storage == nil {
			writeJSON(w, 404, map[string]string{"error": "storage analysis is not enabled on this node"})
			return
		}
		var req struct {
			Host bool `json:"host"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<12)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			writeJSON(w, 400, map[string]string{"error": "invalid request"})
			return
		}
		writeJSON(w, 202, map[string]bool{"started": d.Storage.Start(req.Host)})
	})

	mux.HandleFunc("POST /v1/storage/docker/prune", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			What string `json:"what"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<12)).Decode(&req); err != nil {
			writeJSON(w, 400, map[string]string{"error": "invalid request"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), docker.StorageTimeout)
		defer cancel()
		var freed int64
		var err error
		switch req.What {
		case "images":
			freed, err = d.Docker.PruneDanglingImages(ctx)
		case "buildcache":
			freed, err = d.Docker.PruneBuildCache(ctx)
		default:
			writeJSON(w, 400, map[string]string{"error": "what must be images or buildcache"})
			return
		}
		if err != nil {
			log.Printf("docker prune %s: %v", req.What, err)
			writeJSON(w, 502, map[string]string{"error": "Docker could not clean up: " + err.Error()})
			return
		}
		writeJSON(w, 200, map[string]int64{"reclaimedBytes": freed})
	})

	mux.HandleFunc("DELETE /v1/storage/backups/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if d.Storage == nil {
			writeJSON(w, 404, map[string]string{"error": "storage analysis is not enabled on this node"})
			return
		}
		freed, err := storage.RemoveBackupsOf(d.Storage.Root, id)
		if errors.Is(err, storage.ErrStillThere) {
			writeJSON(w, 409, map[string]string{"error": err.Error()})
			return
		}
		if err != nil {
			log.Printf("remove leftover backups %s: %v", id, err)
			writeJSON(w, 500, map[string]string{"error": "could not remove the backups: " + err.Error()})
			return
		}
		writeJSON(w, 200, map[string]int64{"freedBytes": freed})
	})

	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"status": "ok", "version": d.Version, "protocol": ProtocolVersion, "nodeId": d.NodeID, "selfUpdate": d.Updater != nil})
	})

	mux.HandleFunc("GET /v1/system", func(w http.ResponseWriter, r *http.Request) {
		info, err := d.System.Snapshot()
		if err != nil {
			log.Printf("system snapshot: %v", err)
			writeJSON(w, 500, map[string]string{"error": "failed to read system metrics"})
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		if v, err := d.Docker.Version(ctx); err == nil {
			info.DockerAvailable, info.DockerVersion = true, v
		}
		writeJSON(w, 200, info)
	})

	// ── servers ──
	mux.HandleFunc("PUT /v1/servers/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var spec servers.Spec
		if err := decode(r, &spec); err != nil {
			fail(w, err)
			return
		}
		cid, res, err := d.Servers.EnsureInfo(r.Context(), id, &spec)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"containerId": cid, "fonts": res.Fonts, "warning": res.Warning})
	})

	mux.HandleFunc("GET /v1/servers/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		st, err := d.Servers.Status(ctx, id, r.URL.Query().Get("stats") == "1")
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, st)
	})

	mux.HandleFunc("GET /v1/servers/{id}/logs", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		n, _ := strconv.Atoi(r.URL.Query().Get("tail"))
		ls, err := d.Servers.Logs(r.Context(), id, n)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"lines": ls})
	})

	mux.HandleFunc("GET /v1/servers/{id}/listening", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		ls, err := d.Servers.Listening(r.Context(), id)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"ports": ls})
	})

	mux.HandleFunc("DELETE /v1/servers/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if err := d.Servers.Delete(r.Context(), id, r.URL.Query().Get("purge") == "1"); err != nil {
			fail(w, err)
			return
		}
		if d.SFTPStore != nil {
			if err := d.SFTPStore.Delete(id); err != nil {
				log.Printf("sftp: could not drop the account of deleted server %s: %v", id, err)
			}
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})

	mux.HandleFunc("POST /v1/servers/{id}/power", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var body struct {
			Action string `json:"action"`
		}
		if err := decode(r, &body); err != nil {
			fail(w, err)
			return
		}
		if err := d.Servers.Power(r.Context(), id, body.Action); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})

	mux.HandleFunc("POST /v1/servers/{id}/install", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req servers.InstallRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: an install is already running for this server", servers.ErrConflict))
			return
		}
		if st, err := d.Servers.Status(r.Context(), id, false); err == nil && st.Running {
			fail(w, fmt.Errorf("%w: stop the server before installing", servers.ErrConflict))
			return
		}
		j := d.Jobs.Create("install:"+req.Kind, id)
		go d.Installer.Run(d.Ctx, j.ID, id, d.Servers.Dir(id), req)
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})

	// One command in the server's folder, in a throw-away container made from the server's own image (protocol 16).
	mux.HandleFunc("POST /v1/servers/{id}/shell", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req servers.ShellRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if err := req.Validate(); err != nil {
			fail(w, err)
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: another job is already running for this server", servers.ErrConflict))
			return
		}
		j := d.Jobs.Create("shell", id)
		go func() { d.Jobs.Finish(j.ID, d.Servers.RunShell(d.Ctx, d.Jobs, j.ID, id, req)) }()
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})

	// Database containers (MariaDB, Redis): the daemon builds the container from a validated spec.
	mux.HandleFunc("PUT /v1/services/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var spec dbsvc.Spec
		if err := decode(r, &spec); err != nil {
			fail(w, err)
			return
		}
		if err := spec.Validate(); err != nil {
			fail(w, err)
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: another operation on this service is still running", servers.ErrConflict))
			return
		}
		j := d.Jobs.Create("service", id)
		go func() {
			err := d.Services.Ensure(d.Ctx, id, &spec, func(l string) { d.Jobs.Logf(j.ID, l) })
			d.Jobs.Finish(j.ID, err)
		}()
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})
	mux.HandleFunc("GET /v1/services/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		st, err := d.Services.Status(r.Context(), id)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, st)
	})
	mux.HandleFunc("POST /v1/services/{id}/power", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Action string `json:"action"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if err := d.Services.Power(r.Context(), id, req.Action); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /v1/services/{id}/logs", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		tail, _ := strconv.Atoi(r.URL.Query().Get("tail"))
		l, err := d.Services.Logs(r.Context(), id, tail)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"lines": l})
	})
	mux.HandleFunc("DELETE /v1/services/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if err := d.Services.Remove(r.Context(), id, r.URL.Query().Get("purge") == "1"); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	// Managed Java runtimes: download (checksum-verified), unpack, probe, list, delete.
	mux.HandleFunc("GET /v1/java", func(w http.ResponseWriter, r *http.Request) {
		l, err := d.Installer.ListJava()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"runtimes": l})
	})
	mux.HandleFunc("PUT /v1/java/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req servers.JavaRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: this runtime is already being installed", servers.ErrConflict))
			return
		}
		j := d.Jobs.Create("java", id)
		go d.Installer.InstallJava(d.Ctx, j.ID, id, req)
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})
	mux.HandleFunc("DELETE /v1/java/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: this runtime is being installed", servers.ErrConflict))
			return
		}
		if err := d.Installer.RemoveJava(id); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	// Plugin install job: download into plugins/, verified against the repository checksum.
	mux.HandleFunc("POST /v1/servers/{id}/plugins", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req servers.PluginRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: another job is already running for this server", servers.ErrConflict))
			return
		}
		if !servers.ValidPluginName(req.FileName) {
			fail(w, errors.New("invalid plugin file name"))
			return
		}
		j := d.Jobs.Create("plugin", id)
		go d.Installer.InstallPlugin(d.Ctx, j.ID, d.Servers.Dir(id), req)
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})

	// Inspect jars (protocol 20): checksums and the plugin's own description, so the panel can recognise them in a repository.
	mux.HandleFunc("POST /v1/servers/{id}/plugins/inspect", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Dir   string   `json:"dir"`
			Files []string `json:"files"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		out, err := d.Servers.InspectJars(id, req.Dir, req.Files)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"jars": out})
	})

	// Modrinth modpack (.mrpack) install job: everything is verified in staging, then moved into the server directory.
	mux.HandleFunc("POST /v1/servers/{id}/modpack", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req servers.ModpackRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: another job is already running for this server", servers.ErrConflict))
			return
		}
		if st, err := d.Servers.Status(r.Context(), id, false); err == nil && st.Running {
			fail(w, fmt.Errorf("%w: stop the server before installing a modpack", servers.ErrConflict))
			return
		}
		j := d.Jobs.Create("modpack", id)
		go d.Installer.InstallModpack(d.Ctx, j.ID, d.Servers.Dir(id), req)
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})

	// ── networks ──
	mux.HandleFunc("PUT /v1/networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var spec docker.NetworkSpec
		if err := decode(r, &spec); err != nil {
			fail(w, err)
			return
		}
		nid, err := d.Docker.EnsureNetwork(r.Context(), servers.NetworkName(id), spec)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]string{"networkId": nid})
	})
	mux.HandleFunc("GET /v1/networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		info, err := d.Docker.InspectNetwork(r.Context(), servers.NetworkName(id))
		if errors.Is(err, docker.ErrNotFound) {
			writeJSON(w, 200, map[string]any{"exists": false, "containers": []string{}})
			return
		}
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, info)
	})
	mux.HandleFunc("DELETE /v1/networks/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if err := d.Docker.RemoveNetwork(r.Context(), servers.NetworkName(id)); err != nil && !errors.Is(err, docker.ErrNotFound) {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})

	// Upload a JAR supplied by the administrator. The body is streamed and verified against the signed hash.
	mux.HandleFunc("PUT /v1/servers/{id}/jar", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		hb := auth.BodyFrom(r)
		name := r.URL.Query().Get("name")
		if hb == nil || name == "" {
			fail(w, errors.New("a streamed upload with a declared body hash and ?name= is required"))
			return
		}
		if st, err := d.Servers.Status(r.Context(), id, false); err == nil && st.Running {
			fail(w, fmt.Errorf("%w: stop the server before replacing its jar", servers.ErrConflict))
			return
		}
		sum, size, err := d.Installer.SaveUpload(id, d.Servers.Dir(id), name, hb)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"sha256": sum, "size": size, "verified": false})
	})

	// ── console ──
	// Long-lived newline-delimited JSON stream: {"line":"…"} per output line, {"end":true} when the container stops.
	mux.HandleFunc("GET /v1/servers/{id}/console", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		tail, err := strconv.Atoi(r.URL.Query().Get("tail"))
		if err != nil || tail < -1 || tail > 5000 {
			tail = 200
		}
		fromStart := r.URL.Query().Get("fromStart") == "1"
		// Protocol 19: history of the run before this one (beforeRun=N lines, -1 = all) and the last N lines of the current run
		// (runTail=N, -1 = all) followed live. The caps match the container's log limit.
		hist := func(name string) (int, bool) {
			v := r.URL.Query().Get(name)
			if v == "" {
				return 0, false
			}
			n, err := strconv.Atoi(v)
			if err != nil || n < -1 || n > 1_000_000 {
				n = 200
			}
			return n, true
		}
		before, hasBefore := hist("beforeRun")
		runTail, hasRun := hist("runTail")
		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Time{}) // streams outlive the server-wide write timeout
		started := false
		enc := json.NewEncoder(w)
		begin := func() {
			if !started {
				started = true
				w.Header().Set("Content-Type", "application/x-ndjson")
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(200)
			}
		}
		emit := func(l string) {
			begin()
			if len(l) > 8192 {
				l = l[:8192] + "…"
			}
			_ = enc.Encode(map[string]string{"line": l})
		}
		// Lines are sent when the engine has no more waiting, not one network write per line. The headers go out as soon as the
		// stream is open: a quiet server must not look like one that does not answer.
		ctx := docker.WithStreamHooks(r.Context(), docker.StreamHooks{
			Opened: func() { begin(); _ = rc.Flush() },
			Idle:   func() { _ = rc.Flush() },
		})
		switch {
		case hasBefore:
			err = d.Servers.ConsoleBeforeRun(ctx, id, before, emit)
		case hasRun:
			err = d.Servers.ConsoleRun(ctx, id, runTail, emit)
		default:
			err = d.Servers.Console(ctx, id, tail, fromStart, emit)
		}
		if err != nil && !started {
			fail(w, err)
			return
		}
		begin()
		_ = enc.Encode(map[string]bool{"end": true})
		_ = rc.Flush()
	})

	mux.HandleFunc("POST /v1/servers/{id}/command", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var body struct {
			Command string `json:"command"`
			WaitMs  int    `json:"waitMs"`
		}
		if err := decode(r, &body); err != nil {
			fail(w, err)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second+servers.MaxCommandWait)
		defer cancel()
		if body.WaitMs > 0 {
			lines, more, err := d.Servers.CommandOutput(ctx, id, body.Command, time.Duration(body.WaitMs)*time.Millisecond)
			if err != nil {
				fail(w, err)
				return
			}
			if lines == nil {
				lines = []string{}
			}
			writeJSON(w, 200, map[string]any{"ok": true, "lines": lines, "truncated": more})
			return
		}
		if err := d.Servers.Command(ctx, id, body.Command); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})

	// ── files (confined to the server's data directory) ──
	mux.HandleFunc("GET /v1/servers/{id}/files", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		es, err := d.Servers.ListFiles(id, r.URL.Query().Get("path"))
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"entries": es})
	})
	mux.HandleFunc("GET /v1/servers/{id}/disk", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		u, err := d.Servers.DiskUsage(r.Context(), id, r.URL.Query().Get("path"))
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, u)
	})
	mux.HandleFunc("GET /v1/servers/{id}/files/content", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		q := r.URL.Query()
		var fc *servers.FileContent
		var err error
		if q.Has("offset") || q.Has("length") {
			off, e1 := strconv.ParseInt(q.Get("offset"), 10, 64)
			n, e2 := strconv.ParseInt(q.Get("length"), 10, 64)
			if e1 != nil || e2 != nil {
				fail(w, errors.New("offset and length must be whole numbers"))
				return
			}
			fc, err = d.Servers.ReadFilePart(id, q.Get("path"), off, n)
		} else {
			fc, err = d.Servers.ReadFile(id, q.Get("path"))
		}
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, fc)
	})
	mux.HandleFunc("PUT /v1/servers/{id}/files/content", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var body struct {
			Content        string `json:"content"`
			ExpectedSHA256 string `json:"expectedSha256"`
		}
		if err := decode(r, &body); err != nil {
			fail(w, err)
			return
		}
		n, err := d.Servers.WriteFileIf(id, r.URL.Query().Get("path"), []byte(body.Content), strings.ToLower(body.ExpectedSHA256))
		if err != nil {
			fail(w, err)
			return
		}
		sum := sha256.Sum256([]byte(body.Content))
		writeJSON(w, 200, map[string]any{"size": n, "sha256": hex.EncodeToString(sum[:])})
	})
	mux.HandleFunc("PUT /v1/servers/{id}/files/upload", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		hb := auth.BodyFrom(r)
		if hb == nil {
			fail(w, errors.New("a streamed upload with a declared body hash is required"))
			return
		}
		n, kept, err := d.Servers.UploadFile(id, r.URL.Query().Get("path"), hb, r.URL.Query().Get("keep"))
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, struct {
			Size int64 `json:"size"`
			servers.KeptCopy
		}{n, kept})
	})
	mux.HandleFunc("GET /v1/servers/{id}/files/download", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		f, st, err := d.Servers.OpenDownload(id, r.URL.Query().Get("path"))
		if err != nil {
			fail(w, err)
			return
		}
		defer f.Close()
		_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		w.WriteHeader(200)
		_, _ = io.Copy(w, f)
	})
	mux.HandleFunc("POST /v1/servers/{id}/files/mkdir", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var body struct {
			Path string `json:"path"`
		}
		if err := decode(r, &body); err != nil {
			fail(w, err)
			return
		}
		if err := d.Servers.Mkdir(id, body.Path); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /v1/servers/{id}/files/rename", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var body struct {
			From string `json:"from"`
			To   string `json:"to"`
		}
		if err := decode(r, &body); err != nil {
			fail(w, err)
			return
		}
		if err := d.Servers.RenameFile(id, body.From, body.To); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("DELETE /v1/servers/{id}/files", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		kept, err := d.Servers.DeleteFile(id, r.URL.Query().Get("path"), r.URL.Query().Get("keep"))
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, struct {
			OK bool `json:"ok"`
			servers.KeptCopy
		}{true, kept})
	})

	// Copies kept before files were replaced or removed (protocol 26).
	mux.HandleFunc("GET /v1/servers/{id}/copies", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		l, err := d.Servers.ListCopies(id)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"copies": l})
	})
	mux.HandleFunc("GET /v1/servers/{id}/copies/{copy}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		c, files, more, err := d.Servers.CopyFiles(id, r.PathValue("copy"))
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"copy": c, "files": files, "truncated": more})
	})
	mux.HandleFunc("DELETE /v1/servers/{id}/copies/{copy}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		if err := d.Servers.DeleteCopy(id, r.PathValue("copy")); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /v1/servers/{id}/copies/{copy}/restore", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Paths     []string `json:"paths"`
			Overwrite bool     `json:"overwrite"`
			Keep      string   `json:"keep"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		res, err := d.Servers.RestoreCopy(id, r.PathValue("copy"), req.Paths, req.Overwrite, req.Keep)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, res)
	})

	// The server's own log files and text search (protocol 26).
	mux.HandleFunc("GET /v1/servers/{id}/logs/files", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		l, err := d.Servers.LogFiles(id)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"files": l})
	})
	mux.HandleFunc("GET /v1/servers/{id}/logs/files/{name}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		q := r.URL.Query()
		rg := servers.LogRange{From: -1, To: -1}
		rg.FromLine, _ = strconv.Atoi(q.Get("fromLine"))
		rg.Lines, _ = strconv.Atoi(q.Get("lines"))
		var err error
		if v := q.Get("from"); v != "" {
			rg.From, err = servers.ParseClock(v, false)
		}
		if v := q.Get("to"); v != "" && err == nil {
			rg.To, err = servers.ParseClock(v, true)
		}
		if err != nil {
			fail(w, err)
			return
		}
		p, err := d.Servers.ReadLog(r.Context(), id, r.PathValue("name"), rg)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, p)
	})
	mux.HandleFunc("GET /v1/servers/{id}/files/grep", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		q := r.URL.Query()
		max, _ := strconv.Atoi(q.Get("max"))
		res, err := d.Servers.Grep(r.Context(), id, q.Get("path"), q.Get("q"), q.Get("glob"), q.Get("ignoreCase") == "1", max)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, res)
	})

	// File-manager archive operations (protocol 10). Zip/extract/copy run as jobs because they can take minutes.
	fileJob := func(kind string, run func(j *jobs.Job, progress func(done, total int64)) (any, error)) func(http.ResponseWriter, *http.Request, string) {
		return func(w http.ResponseWriter, r *http.Request, id string) {
			if d.Jobs.ActiveFor(id) != nil {
				fail(w, fmt.Errorf("%w: another job is already running for this server", servers.ErrConflict))
				return
			}
			j := d.Jobs.Create(kind, id)
			go func() {
				res, err := run(j, func(done, total int64) {
					if total > 0 {
						pct := int(done * 100 / total)
						if pct > 99 {
							pct = 99
						}
						d.Jobs.Update(j.ID, func(x *jobs.Job) { x.Progress = pct })
					}
				})
				if err == nil && res != nil {
					if b, e := json.Marshal(res); e == nil {
						d.Jobs.Update(j.ID, func(x *jobs.Job) { x.Detail = string(b) })
					}
				}
				d.Jobs.Finish(j.ID, err)
			}()
			writeJSON(w, 202, map[string]string{"jobId": j.ID})
		}
	}
	mux.HandleFunc("POST /v1/servers/{id}/files/zip", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Paths []string `json:"paths"`
			Dest  string   `json:"dest"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		fileJob("files:zip", func(j *jobs.Job, p func(int64, int64)) (any, error) {
			n, err := d.Servers.CreateZip(id, req.Paths, req.Dest, p)
			return map[string]any{"path": req.Dest, "size": n}, err
		})(w, r, id)
	})
	mux.HandleFunc("POST /v1/servers/{id}/files/extract", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Path      string `json:"path"`
			Dest      string `json:"dest"`
			Overwrite bool   `json:"overwrite"`
			Strip     bool   `json:"strip"`
			Keep      string `json:"keep"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		fileJob("files:extract", func(j *jobs.Job, p func(int64, int64)) (any, error) {
			res, err := d.Servers.ExtractStrip(id, req.Path, req.Dest, req.Overwrite, req.Strip, req.Keep, p)
			return res, err
		})(w, r, id)
	})
	// Import inbox (protocol 15): existing server folders the administrator placed on the node.
	mux.HandleFunc("GET /v1/import", func(w http.ResponseWriter, r *http.Request) {
		list, err := d.Servers.ListInbox()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"dir": d.Servers.InboxDir(), "folders": list})
	})
	mux.HandleFunc("POST /v1/import/inspect", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name string `json:"name"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		info, err := d.Servers.InspectInbox(req.Name)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, info)
	})
	mux.HandleFunc("DELETE /v1/import/{name}", func(w http.ResponseWriter, r *http.Request) {
		if err := d.Servers.DeleteInbox(r.PathValue("name")); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /v1/servers/{id}/files/import", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Name string `json:"name"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		fileJob("files:import", func(j *jobs.Job, p func(int64, int64)) (any, error) {
			return d.Servers.ImportInbox(id, req.Name, p)
		})(w, r, id)
	})
	mux.HandleFunc("POST /v1/servers/{id}/files/copy", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req struct {
			Paths []string `json:"paths"`
			Dest  string   `json:"dest"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		fileJob("files:copy", func(j *jobs.Job, p func(int64, int64)) (any, error) {
			out, err := d.Servers.CopyPaths(id, req.Paths, req.Dest, p)
			return map[string]any{"paths": out}, err
		})(w, r, id)
	})
	// Streams a zip of the selection straight to the caller (nothing is written to the server's disk).
	mux.HandleFunc("GET /v1/servers/{id}/files/zip", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		paths := r.URL.Query()["path"]
		// validate first so a bad selection is a clean error, not a broken download
		if err := d.Servers.CheckSelection(id, paths); err != nil {
			fail(w, err)
			return
		}
		_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
		w.Header().Set("Content-Type", "application/zip")
		w.WriteHeader(200)
		if err := d.Servers.ZipTo(id, paths, w, "", nil); err != nil {
			log.Printf("zip download of %s failed midway: %v", id, err)
		}
	})

	// ── backups (protocol 5) ──
	mux.HandleFunc("POST /v1/servers/{id}/backups", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !validID(w, id) {
			return
		}
		var req backup.CreateRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		if !backup.ValidID(req.BackupID) {
			fail(w, errors.New("invalid backup id"))
			return
		}
		if err := backup.ValidateExcludes(req.Exclude); err != nil {
			fail(w, err)
			return
		}
		if req.S3 != nil {
			if err := req.S3.Validate(); err != nil {
				fail(w, err)
				return
			}
			if req.Key == "" || strings.HasPrefix(req.Key, "/") || strings.Contains(req.Key, "..") {
				fail(w, errors.New("invalid object key"))
				return
			}
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: another job is already running for this server", servers.ErrConflict))
			return
		}
		if _, err := os.Stat(d.Servers.Dir(id)); err != nil {
			fail(w, servers.ErrNotFound)
			return
		}
		if err := d.Servers.CheckDisk(id); err != nil {
			fail(w, err)
			return
		}
		j := d.Jobs.Create("backup", id)
		go d.Backups.Create(d.Ctx, j.ID, id, req)
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})

	mux.HandleFunc("POST /v1/servers/{id}/backups/{bid}/restore", func(w http.ResponseWriter, r *http.Request) {
		id, bid := r.PathValue("id"), r.PathValue("bid")
		if !validID(w, id) {
			return
		}
		var req backup.RestoreRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		req.BackupID = bid
		if !backup.ValidID(bid) || len(req.SHA256) != 64 {
			fail(w, errors.New("invalid backup id or sha256"))
			return
		}
		if req.S3 != nil {
			if err := req.S3.Validate(); err != nil {
				fail(w, err)
				return
			}
		}
		if d.Jobs.ActiveFor(id) != nil {
			fail(w, fmt.Errorf("%w: another job is already running for this server", servers.ErrConflict))
			return
		}
		if st, err := d.Servers.Status(r.Context(), id, false); err == nil && st.Running {
			fail(w, fmt.Errorf("%w: stop the server before restoring a backup", servers.ErrConflict))
			return
		}
		j := d.Jobs.Create("restore", id)
		go func() {
			unlock := d.Servers.Lock(id)
			defer unlock()
			d.Backups.Restore(d.Ctx, j.ID, id, req)
		}()
		writeJSON(w, 202, map[string]string{"jobId": j.ID})
	})

	mux.HandleFunc("POST /v1/servers/{id}/backups/{bid}/delete", func(w http.ResponseWriter, r *http.Request) {
		id, bid := r.PathValue("id"), r.PathValue("bid")
		if !validID(w, id) {
			return
		}
		var req backup.DeleteRequest
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
		defer cancel()
		if err := d.Backups.Delete(ctx, id, bid, req); err != nil {
			writeJSON(w, 502, map[string]string{"error": err.Error()})
			return
		}
		w.WriteHeader(204)
	})

	// Receives a backup archive from the panel (server transfer). Streamed with a signed, declared sha256.
	mux.HandleFunc("PUT /v1/servers/{id}/backups/{bid}/upload", func(w http.ResponseWriter, r *http.Request) {
		id, bid := r.PathValue("id"), r.PathValue("bid")
		if !validID(w, id) {
			return
		}
		hb := auth.BodyFrom(r)
		if hb == nil || !backup.ValidID(bid) {
			fail(w, errors.New("a streamed upload with a declared body hash and a valid backup id is required"))
			return
		}
		sum, size, err := d.Backups.SaveUpload(id, bid, hb)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"sha256": sum, "size": size})
	})
	mux.HandleFunc("GET /v1/servers/{id}/backups/{bid}/download", func(w http.ResponseWriter, r *http.Request) {
		id, bid := r.PathValue("id"), r.PathValue("bid")
		if !validID(w, id) {
			return
		}
		if !backup.ValidID(bid) {
			fail(w, errors.New("invalid backup id"))
			return
		}
		f, err := os.Open(d.Backups.File(id, bid))
		if err != nil {
			writeJSON(w, 404, map[string]string{"error": "the backup file is not stored on this node"})
			return
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			fail(w, err)
			return
		}
		_ = http.NewResponseController(w).SetWriteDeadline(time.Time{})
		w.Header().Set("Content-Type", "application/gzip")
		w.Header().Set("Content-Length", strconv.FormatInt(st.Size(), 10))
		_, _ = io.Copy(w, f)
	})

	// Connectivity check for an S3 destination (credentials come from the panel per request).
	mux.HandleFunc("POST /v1/s3/test", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			S3     s3.Config `json:"s3"`
			Prefix string    `json:"prefix"`
		}
		if err := decode(r, &req); err != nil {
			fail(w, err)
			return
		}
		cl, err := s3.New(req.S3)
		if err == nil {
			ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
			defer cancel()
			err = cl.Check(ctx, req.Prefix)
		}
		if err != nil {
			writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{"ok": true})
	})

	mux.HandleFunc("GET /v1/jobs/{id}", func(w http.ResponseWriter, r *http.Request) {
		j, ok := d.Jobs.Get(r.PathValue("id"))
		if !ok {
			writeJSON(w, 404, map[string]string{"error": "job not found"})
			return
		}
		writeJSON(w, 200, j)
	})

	// Host-level port availability probe (catches non-Docker services too).
	mux.HandleFunc("POST /v1/ports/check", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			HostIP   string `json:"hostIp"`
			Port     int    `json:"port"`
			Protocol string `json:"protocol"`
		}
		if err := decode(r, &b); err != nil {
			fail(w, err)
			return
		}
		if net.ParseIP(b.HostIP) == nil || b.Port < 1 || b.Port > 65535 || (b.Protocol != "tcp" && b.Protocol != "udp") {
			fail(w, errors.New("invalid hostIp/port/protocol"))
			return
		}
		addr := net.JoinHostPort(b.HostIP, fmt.Sprint(b.Port))
		var err error
		if b.Protocol == "tcp" {
			var l net.Listener
			if l, err = net.Listen("tcp", addr); err == nil {
				l.Close()
			}
		} else {
			var l net.PacketConn
			if l, err = net.ListenPacket("udp", addr); err == nil {
				l.Close()
			}
		}
		resp := map[string]any{"available": err == nil}
		if err != nil {
			resp["reason"] = err.Error()
		}
		writeJSON(w, 200, resp)
	})

	h := d.Auth.Middleware(mux, log.Printf)
	return limitHeaders(h)
}

func limitHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
