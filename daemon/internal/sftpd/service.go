package sftpd

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	maxConns        = 100
	maxConnsPerIP   = 8
	failLimit       = 8                // failed logins from one address ...
	failWindow      = 10 * time.Minute // ... within this long lock it out ...
	lockoutDuration = 10 * time.Minute // ... for this long
	maxHashing      = 4                // password checks running at once (each costs a PBKDF2 run)
)

type failure struct {
	count int
	first time.Time
	until time.Time
}

// Service is the SFTP listener of one node.
type Service struct {
	Store   *Store
	Backend Backend
	HostKey ed25519.PrivateKey
	Logf    func(format string, args ...any)
	// FailDelay is how long a failed password attempt is held back (slows guessing down on one connection).
	FailDelay time.Duration

	mu     sync.Mutex
	ln     net.Listener
	conns  map[net.Conn]struct{}
	perIP  map[string]int
	fails  map[string]*failure
	hashes chan struct{}
	signer ssh.Signer
}

func (s *Service) init() {
	if s.Logf == nil {
		s.Logf = func(string, ...any) {}
	}
	s.conns = map[net.Conn]struct{}{}
	s.perIP = map[string]int{}
	s.fails = map[string]*failure{}
	s.hashes = make(chan struct{}, maxHashing)
}

// dummyIterations is the work factor the panel gives every real account (apps/api/src/servers/sftp.ts, SFTP_ITERATIONS). The
// stand-in below must cost the same, or a refusal of an unknown name would be several times faster than a refusal of a known
// one and the difference would tell an outsider which user names exist.
const dummyIterations = 600_000

// dummy is checked when the user name is unknown, so that unknown and known names take equally long to refuse.
var dummy = func() Credential {
	c, _ := Make("-", "dummy.user", "dummy", false, dummyIterations)
	return c
}()

// Authenticate checks a password login from ip (an address without port): lock-outs, the PBKDF2 verifier, and the
// same cost for unknown names as for known ones.
func (s *Service) Authenticate(user, password, ip string) (*Account, error) {
	if s.locked(ip) {
		return nil, ErrLockedOut
	}
	s.hashes <- struct{}{}
	defer func() { <-s.hashes }()
	c, ok := s.Store.byUsername(user)
	if !ok {
		dummy.Matches(password)
		s.noteFailure(ip)
		s.Logf("sftp: %s: refused login for unknown user %q", ip, truncate(user))
		return nil, errors.New("denied")
	}
	if !c.Matches(password) {
		s.noteFailure(ip)
		s.Logf("sftp: %s: wrong password for %q (server %s)", ip, c.Username, c.ServerID)
		return nil, errors.New("denied")
	}
	s.mu.Lock()
	delete(s.fails, ip)
	s.mu.Unlock()
	return &Account{ServerID: c.ServerID, Username: c.Username, ReadOnly: c.ReadOnly}, nil
}

func truncate(s string) string {
	if len(s) > 40 {
		return s[:40] + "…"
	}
	return s
}

func (s *Service) locked(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.fails[ip]
	return f != nil && time.Now().Before(f.until)
}

func (s *Service) noteFailure(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	f := s.fails[ip]
	if f == nil || now.Sub(f.first) > failWindow {
		f = &failure{first: now}
		s.fails[ip] = f
	}
	f.count++
	if f.count >= failLimit {
		f.until = now.Add(lockoutDuration)
		f.count = 0
		f.first = now
		s.Logf("sftp: %s: locked out for %s after repeated failed logins", ip, lockoutDuration)
	}
	if len(s.fails) > 10000 { // bounded memory under a spray from many addresses
		for k, v := range s.fails {
			if now.After(v.until) && now.Sub(v.first) > failWindow {
				delete(s.fails, k)
			}
		}
	}
}

// Serve accepts connections until the listener is closed.
func (s *Service) Serve(ln net.Listener) error {
	s.init()
	s.mu.Lock()
	s.ln = ln
	s.mu.Unlock()
	signer, err := ssh.NewSignerFromKey(s.HostKey)
	if err != nil {
		return err
	}
	s.signer = signer
	for {
		nc, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		ip, _, _ := net.SplitHostPort(nc.RemoteAddr().String())
		if !s.admit(nc, ip) {
			nc.Close()
			continue
		}
		go func() {
			defer s.release(nc, ip)
			s.serveConn(nc, ip)
		}()
	}
}

func (s *Service) admit(nc net.Conn, ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.conns) >= maxConns || s.perIP[ip] >= maxConnsPerIP {
		return false
	}
	s.conns[nc] = struct{}{}
	s.perIP[ip]++
	return true
}

func (s *Service) release(nc net.Conn, ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.conns, nc)
	if s.perIP[ip]--; s.perIP[ip] <= 0 {
		delete(s.perIP, ip)
	}
}

// Close stops listening and drops every connection.
func (s *Service) Close(ctx context.Context) {
	s.mu.Lock()
	if s.ln != nil {
		s.ln.Close()
	}
	for c := range s.conns {
		c.Close()
	}
	s.mu.Unlock()
}

// Addr is the address the service listens on ("" when it does not).
func (s *Service) Addr() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ln == nil {
		return ""
	}
	return s.ln.Addr().String()
}

// Fingerprint is the host key fingerprint in the form OpenSSH shows ("SHA256:…").
func Fingerprint(pub ed25519.PublicKey) string {
	k, err := ssh.NewPublicKey(pub)
	if err != nil {
		return ""
	}
	return ssh.FingerprintSHA256(k)
}

// LoadOrCreateHostKey reads the Ed25519 host key at path (PKCS#8 PEM), creating it on first use. It never changes by
// itself: clients pin it, and a changed host key looks like a man-in-the-middle to them.
func LoadOrCreateHostKey(path string) (ed25519.PrivateKey, error) {
	if b, err := os.ReadFile(path); err == nil {
		blk, _ := pem.Decode(b)
		if blk == nil {
			return nil, errors.New("host key file is not PEM")
		}
		k, err := x509.ParsePKCS8PrivateKey(blk.Bytes)
		if err != nil {
			return nil, err
		}
		ek, ok := k.(ed25519.PrivateKey)
		if !ok {
			return nil, errors.New("host key is not Ed25519")
		}
		return ek, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		return nil, err
	}
	return priv, nil
}
