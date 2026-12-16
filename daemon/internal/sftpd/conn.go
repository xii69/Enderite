package sftpd

import (
	"errors"
	"io"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// One SSH connection. The SSH protocol itself (key exchange, encryption, flow control, password authentication) is
// golang.org/x/crypto/ssh, and the file protocol is github.com/pkg/sftp; this file only decides what a connection may
// do: log in with a password, open one "session" channel, and start the "sftp" subsystem on it. Shells, commands,
// port forwarding, agent forwarding, public keys and keyboard-interactive logins are all refused.

const (
	maxAuthTries = 4
	maxPassword  = 1024

	XX
	idleTimeout = 15 * time.Minute
	// lingerTime is how long a connection whose SFTP session has ended waits for the client to disconnect. Hanging up at
	// once would reset the connection under the client's own CLOSE, which clients report as an error.
	lingerTime = 2 * time.Second
)

// algorithms are the library's defaults minus the SHA-1 based ones (diffie-hellman-group14-sha1, hmac-sha1,
// hmac-sha1-96) that it still offers for old clients. Every SFTP client of the last ten years speaks the rest.
var algorithms = ssh.Config{
	KeyExchanges: []string{"mlkem768x25519-sha256", "curve25519-sha256", "curve25519-sha256@libssh.org",
		"ecdh-sha2-nistp256", "ecdh-sha2-nistp384", "ecdh-sha2-nistp521", "diffie-hellman-group14-sha256"},
	Ciphers: []string{"aes128-gcm@openssh.com", "aes256-gcm@openssh.com", "chacha20-poly1305@openssh.com",
		"aes128-ctr", "aes192-ctr", "aes256-ctr"},
	MACs: []string{"hmac-sha2-256-etm@openssh.com", "hmac-sha2-512-etm@openssh.com", "hmac-sha2-256", "hmac-sha2-512"},
}

// authTimeout is how long a client has from connecting to being logged in (a variable only so that tests can shorten it).
var authTimeout = 30 * time.Second

// Account is what a successful login stands for.
type Account struct {
	ServerID string
	Username string
	ReadOnly bool
}

// idleConn sets a fresh read deadline before every read once the login is done, so that a connection on which nothing
// arrives for idleTimeout is dropped.
type idleConn struct {
	net.Conn
	idle atomic.Int64 // nanoseconds; 0 until the login succeeds
}

func (c *idleConn) Read(b []byte) (int, error) {
	if d := c.idle.Load(); d > 0 {
		_ = c.Conn.SetReadDeadline(time.Now().Add(time.Duration(d)))
	}
	return c.Conn.Read(b)
}

func (s *Service) serveConn(nc net.Conn, ip string) {
	defer nc.Close()
	_ = nc.SetDeadline(time.Now().Add(authTimeout))
	conn := &idleConn{Conn: nc}

	var acct *Account
	cfg := &ssh.ServerConfig{
		Config:        algorithms,
		ServerVersion: "SSH-2.0-Enderite",
		MaxAuthTries:  maxAuthTries,
		PasswordCallback: func(meta ssh.ConnMetadata, pw []byte) (*ssh.Permissions, error) {
			if len(pw) > maxPassword {
				return nil, errors.New("denied")
			}
			a, err := s.Authenticate(meta.User(), string(pw), ip)
			if err != nil || a == nil {
				if errors.Is(err, ErrLockedOut) {
					nc.Close() // nothing more is checked from a locked-out address
					return nil, err
				}
				if s.FailDelay > 0 {
					time.Sleep(s.FailDelay)
				}
				return nil, errors.New("denied")
			}
			acct = a
			return &ssh.Permissions{}, nil
		},
	}
	cfg.AddHostKey(s.signer)

	sc, chans, reqs, err := ssh.NewServerConn(conn, cfg)
	if err != nil {
		if !errors.Is(err, io.EOF) && !errors.Is(err, net.ErrClosed) {
			s.Logf("sftp: %s: handshake or login failed: %v", ip, err)
		}
		return
	}
	defer sc.Close()
	_ = nc.SetDeadline(time.Time{})
	conn.idle.Store(int64(idleTimeout))
	s.Store.recordLogin(acct.ServerID, ip)
	s.Logf("sftp: %s: %q signed in (server %s%s)", ip, acct.Username, acct.ServerID, map[bool]string{true: ", read-only"}[acct.ReadOnly])

	go ssh.DiscardRequests(reqs) // global requests (port forwarding and the like): all refused
	var once sync.Once
	sessionTaken := false
	for nch := range chans {
		if nch.ChannelType() != "session" {
			_ = nch.Reject(ssh.UnknownChannelType, "only session channels are available")
			continue
		}
		if sessionTaken {
			_ = nch.Reject(ssh.ResourceShortage, "one session per connection")
			continue
		}
		sessionTaken = true
		ch, creqs, err := nch.Accept()
		if err != nil {
			return
		}
		go s.serveSession(ch, creqs, acct, ip, func() {
			// The session is over: give the client a moment to hang up by itself, then drop the connection.
			once.Do(func() { time.AfterFunc(lingerTime, func() { sc.Close() }) })
		})
	}
}

// serveSession answers the requests of the one session channel. Only "subsystem sftp" is accepted, once.
func (s *Service) serveSession(ch ssh.Channel, reqs <-chan *ssh.Request, acct *Account, ip string, done func()) {
	started := false
	for req := range reqs {
		ok := false
		if req.Type == "subsystem" && !started {
			var p struct{ Name string }
			if ssh.Unmarshal(req.Payload, &p) == nil && p.Name == "sftp" {
				root, err := s.Backend.OpenRoot(acct.ServerID)
				if err != nil {
					s.Logf("sftp: %s: cannot open the folder of server %s: %v", ip, acct.ServerID, err)
				} else {
					ok, started = true, true
					go func() {
						s.runSFTP(ch, root, acct)
						done()
					}()
				}
			}
		}
		if req.WantReply {
			_ = req.Reply(ok, nil)
		}
	}
	if !started {
		ch.Close()
		done()
	}
}

// runSFTP serves the file protocol on the channel until the client ends it, then closes the channel the way sshd does.
func (s *Service) runSFTP(ch ssh.Channel, root *os.Root, acct *Account) {
	fsys := &fileSystem{root: root, be: s.Backend, serverID: acct.ServerID, readOnly: acct.ReadOnly}
	err := sftp.NewRequestServer(ch, fsys.handlers()).Serve() // closes every file the client left open
	root.Close()
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, net.ErrClosed) {
		s.Logf("sftp: %s: session of %q ended: %v", acct.ServerID, acct.Username, err)
	}
	_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
	ch.Close()
}
