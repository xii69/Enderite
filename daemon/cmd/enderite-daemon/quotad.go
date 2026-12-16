package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/xii69/enderite/daemon/internal/quota"
)

// runQuotad is the root-owned helper behind the hard disk quota: `enderite-daemon quotad -root DIR -owner UID:GID
// -allow-uid UID`. It only mounts/unmounts/resizes images under <root>/quota and <root>/servers.
func runQuotad(args []string) int {
	fs := flag.NewFlagSet("quotad", flag.ExitOnError)
	root := fs.String("root", "/var/lib/enderite", "data root (the daemon's dataRoot)")
	sock := fs.String("socket", "/run/enderite/quota.sock", "unix socket to listen on")
	owner := fs.String("owner", "", "uid:gid that owns server files (the container user)")
	allow := fs.Int("allow-uid", -1, "uid of the daemon allowed to use the socket (root is always allowed)")
	sockGID := fs.Int("socket-gid", -1, "group that may open the socket")
	trimEvery := fs.Duration("trim-interval", time.Hour, "how often freed space inside server disks is given back to the host (0 turns it off)")
	_ = fs.Parse(args)
	if os.Geteuid() != 0 {
		fmt.Fprintln(os.Stderr, "quotad must run as root")
		return 1
	}
	parts := strings.SplitN(*owner, ":", 2)
	uid, e1 := strconv.Atoi(parts[0])
	gid := uid
	if len(parts) == 2 {
		g, e2 := strconv.Atoi(parts[1])
		if e2 != nil {
			e1 = e2
		}
		gid = g
	}
	if e1 != nil || *owner == "" {
		fmt.Fprintln(os.Stderr, "quotad: -owner uid:gid is required")
		return 1
	}
	ln, err := quota.Listen(*sock, *sockGID)
	if err != nil {
		log.Printf("quotad: %v", err)
		return 1
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	log.Printf("quotad: serving %s for data root %s", *sock, *root)
	ops := &quota.Ops{Root: *root, UID: uid, GID: gid}
	if err := ops.PrepareImageDir(); err != nil {
		log.Printf("quotad: WARNING image folder: %v", err)
	}
	// After a reboot no server disk is mounted; bring them all back now, not only when a server is started.
	n, problems := ops.MountAll(ctx)
	log.Printf("quotad: mounted %d server disk(s) at start", n)
	for _, p := range problems {
		log.Printf("quotad: WARNING %s", p)
	}
	if err := quota.Serve(ctx, ln, ops, *allow, *trimEvery); err != nil {
		log.Printf("quotad: %v", err)
		return 1
	}
	return 0
}

// runQuotaPing exits 0 when the quota service answers (used by the installer's health check).
func runQuotaPing(args []string) int {
	fs := flag.NewFlagSet("quota-ping", flag.ExitOnError)
	sock := fs.String("socket", "/run/enderite/quota.sock", "quota service socket")
	_ = fs.Parse(args)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := (&quota.Client{Socket: *sock}).Ping(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}
