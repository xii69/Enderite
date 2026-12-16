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
	Op string `json:"op"` // ping | mount_all | ensure | retire | restore_ok | restore_fail | destroy
	ID string `json:"id,omitempty"`
	MB int64  `json:"mb,omitempty"`
}

type Response struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	Code  string `json:"code,omitempty"`
}

// Serve answers requests on ln until ctx ends. Only root and allowUID (the daemon's user) may talk to it.
func Serve(ctx context.Context, ln net.Listener, ops *Ops, allowUID int) error {
	var mu sync.Mutex // one filesystem operation at a time
	go func() { <-ctx.Done(); _ = ln.Close() }()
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
	}
	return &Error{CodeBad, "unknown operation"}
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
func (c *Client) Destroy(ctx context.Context, id string) error {
	return c.do(ctx, Request{Op: "destroy", ID: id})
}
