package quota

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Request struct {
	Op string `json:"op"` // ping | mount_all | ensure | retire | restore_ok | restore_fail | destroy | trim
	ID string `json:"id,omitempty"`
	MB int64  `json:"mb,omitempty"`
}

type Response struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	Code  string `json:"code,omitempty"`
}

// Serve answers requests on ln until ctx ends. Only root and allowUID (the daemon's user) may talk to it.
// When trimEvery is above zero it also trims every mounted server disk shortly after start and then at that interval.
func Serve(ctx context.Context, ln net.Listener, ops *Ops, allowUID int, trimEvery time.Duration) error {
	var mu sync.Mutex // one filesystem operation at a time
	go func() { <-ctx.Done(); _ = ln.Close() }()
	if trimEvery > 0 {
		go trimLoop(ctx, ops, &mu, trimEvery)
	}
	for {
		c, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		go func() {
			defer c.Close()
			if !peerAllowed(c, allowUID) {
				_ = json.NewEncoder(c).Encode(Response{Error: "forbidden"})
				return
			}
			_ = c.SetDeadline(time.Now().Add(31 * time.Minute))
			line, err := bufio.NewReaderSize(c, 4096).ReadBytes('\n')
			if err != nil || len(line) > 4000 {
				_ = json.NewEncoder(c).Encode(Response{Error: "bad request"})
				return
			}
			var rq Request
			if json.Unmarshal(line, &rq) != nil {
				_ = json.NewEncoder(c).Encode(Response{Error: "bad request"})
				return
			}
			mu.Lock()
			err = handle(ctx, ops, rq)
			mu.Unlock()
			rs := Response{OK: err == nil}
			if err != nil {
				rs.Error = err.Error()
				var qe *Error
				if errors.As(err, &qe) {
					rs.Code = qe.Code
				}
				log.Printf("quotad: %s %s: %v", rq.Op, rq.ID, err)
			}
			_ = json.NewEncoder(c).Encode(rs)
		}()
	}
}

func handle(ctx context.Context, o *Ops, rq Request) error {
	switch rq.Op {
	case "ping":
		return nil
	case "mount_all":
		n, problems := o.MountAll(ctx)
		if n > 0 {
			log.Printf("quotad: mounted %d server disk(s)", n)
		}
		for _, p := range problems {
			log.Printf("quotad: WARNING %s", p)
		}
		if len(problems) > 0 {
			return &Error{CodeConflict, strings.Join(problems, "; ")}
		}
		return nil
	case "ensure":
		return o.Ensure(ctx, rq.ID, rq.MB)
	case "retire":
		return o.Retire(ctx, rq.ID)
	case "restore_ok":
		return o.RestoreDone(ctx, rq.ID, true)
	case "restore_fail":
		return o.RestoreDone(ctx, rq.ID, false)
	case "destroy":
		return o.Destroy(ctx, rq.ID)
	case "trim":
		out, err := o.Trim(ctx, rq.ID)
		if err == nil && out != "" {
			log.Printf("quotad: %s", out)
		}
		return err
	}
	return &Error{CodeBad, "unknown operation"}
}

// trimDelay is how long after start the first trim waits, so it does not compete with servers booting after a reboot.
const trimDelay = 5 * time.Minute

// trimLoop runs TrimAll now (after trimDelay) and then every interval.
func trimLoop(ctx context.Context, o *Ops, mu *sync.Mutex, every time.Duration) {
	t := time.NewTimer(trimDelay)
	defer t.Stop()
	unsupported := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		TrimAll(ctx, o, mu, &unsupported)
		t.Reset(every)
	}
}

// TrimAll trims every mounted server disk, one at a time, holding mu only for one disk so requests from the daemon
// (start, resize, restore) are never held up for long. A host whose disk cannot punch holes into files is logged once.
func TrimAll(ctx context.Context, o *Ops, mu *sync.Mutex, unsupported *bool) {
	for _, id := range o.MountedIDs() {
		if ctx.Err() != nil {
			return
		}
		mu.Lock()
		out, err := o.Trim(ctx, id)
		mu.Unlock()
		switch {
		case err != nil && strings.Contains(err.Error(), "not supported"):
			if !*unsupported {
				log.Printf("quotad: this machine cannot give freed space inside server disks back (%v); disk images will not shrink", err)
				*unsupported = true
			}
			return
		case err != nil:
			log.Printf("quotad: trim %s: %v", id, err)
		case out != "" && !strings.Contains(out, "(0 bytes)"):
			log.Printf("quotad: %s", out)
		}
	}
}

func peerAllowed(c net.Conn, allowUID int) bool {
	uc, ok := c.(*net.UnixConn)
	if !ok {
		return false
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return false
	}
	var cred *syscall.Ucred
	var cerr error
	if err := raw.Control(func(fd uintptr) {
		cred, cerr = syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
	}); err != nil || cerr != nil {
		return false
	}
	return cred.Uid == 0 || int(cred.Uid) == allowUID
}

// Listen creates the unix socket (mode 0660, group gid) for Serve.
func Listen(path string, gid int) (net.Listener, error) {
	_ = os.Remove(path)
	if err := os.MkdirAll(dirOf(path), 0o755); err != nil {
		return nil, err
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o660); err != nil {
		ln.Close()
		return nil, err
	}
	if gid >= 0 {
		if err := os.Chown(path, 0, gid); err != nil {
			ln.Close()
			return nil, err
		}
	}
	return ln, nil
}

func dirOf(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			if i == 0 {
				return "/"
			}
			return p[:i]
		}
	}
	return "."
}

// Client talks to a running quotad. It implements Quotaer.
type Client struct{ Socket string }

func (c *Client) do(ctx context.Context, rq Request) error {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "unix", c.Socket)
	if err != nil {
		return fmt.Errorf("the quota service is not reachable at %s (is enderite-quota running?): %w", c.Socket, err)
	}
	defer conn.Close()
	dl := time.Now().Add(31 * time.Minute)
	if t, ok := ctx.Deadline(); ok && t.Before(dl) {
		dl = t
	}
	_ = conn.SetDeadline(dl)
	b, _ := json.Marshal(rq)
	if _, err := conn.Write(append(b, '\n')); err != nil {
		return err
	}
	var rs Response
	if err := json.NewDecoder(conn).Decode(&rs); err != nil {
		return fmt.Errorf("quota service: %w", err)
	}
	if !rs.OK {
		return &Error{Code: rs.Code, Msg: rs.Error}
	}
	return nil
}

func (c *Client) Ping(ctx context.Context) error { return c.do(ctx, Request{Op: "ping"}) }

// MountAll asks the service to re-mount every server image that is not mounted (see Ops.MountAll).
func (c *Client) MountAll(ctx context.Context) error { return c.do(ctx, Request{Op: "mount_all"}) }
func (c *Client) Ensure(ctx context.Context, id string, mb int64) error {
	return c.do(ctx, Request{Op: "ensure", ID: id, MB: mb})
}
func (c *Client) Retire(ctx context.Context, id string) error {
	return c.do(ctx, Request{Op: "retire", ID: id})
}
func (c *Client) RestoreDone(ctx context.Context, id string, ok bool) error {
	op := "restore_fail"
	if ok {
		op = "restore_ok"
	}
	return c.do(ctx, Request{Op: op, ID: id})
}

// Trim asks the service to give the free space inside a server's disk back to the host right away (see Ops.Trim).
func (c *Client) Trim(ctx context.Context, id string) error {
	return c.do(ctx, Request{Op: "trim", ID: id})
}
func (c *Client) Destroy(ctx context.Context, id string) error {
	return c.do(ctx, Request{Op: "destroy", ID: id})
}
