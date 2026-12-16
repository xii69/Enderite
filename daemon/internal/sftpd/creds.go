package sftpd

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"time"
)

// The panel keeps the SFTP account of every server and pushes a salted PBKDF2-HMAC-SHA256 verifier (never the
// password) to the node. The node stores the verifiers itself so that SFTP keeps working while the panel is down.

var (
	ErrUsernameTaken = errors.New("that SFTP username belongs to another server on this node")
	ErrBadCredential = errors.New("invalid SFTP account")
	ErrLockedOut     = errors.New("too many failed logins from this address")

	usernameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{2,39}$`)
)

const (
	MinIterations = 100_000
	MaxIterations = 2_000_000
	hashLen       = 32
)

type Credential struct {
	ServerID   string `json:"serverId"`
	Username   string `json:"username"`
	ReadOnly   bool   `json:"readOnly"`
	Iterations int    `json:"iterations"`
	Salt       string `json:"salt"` // base64
	Hash       string `json:"hash"` // base64, PBKDF2-HMAC-SHA256 of the password
	LastLogin  string `json:"lastLoginAt,omitempty"`
	LastIP     string `json:"lastLoginIp,omitempty"`
}

func (c *Credential) validate() error {
	if !usernameRe.MatchString(c.Username) || c.ServerID == "" {
		return fmt.Errorf("%w: bad username or server", ErrBadCredential)
	}
	if c.Iterations < MinIterations || c.Iterations > MaxIterations {
		return fmt.Errorf("%w: iterations must be %d-%d", ErrBadCredential, MinIterations, MaxIterations)
	}
	salt, err := base64.StdEncoding.DecodeString(c.Salt)
	if err != nil || len(salt) < 16 || len(salt) > 64 {
		return fmt.Errorf("%w: salt must be 16-64 bytes", ErrBadCredential)
	}
	h, err := base64.StdEncoding.DecodeString(c.Hash)
	if err != nil || len(h) != hashLen {
		return fmt.Errorf("%w: hash must be %d bytes", ErrBadCredential, hashLen)
	}
	return nil
}

// Make builds a credential from a password (used by tests and tools; the panel has its own implementation).
func Make(serverID, username, password string, readOnly bool, iterations int) (Credential, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return Credential{}, err
	}
	h, err := pbkdf2.Key(sha256.New, password, salt, iterations, hashLen)
	if err != nil {
		return Credential{}, err
	}
	return Credential{ServerID: serverID, Username: username, ReadOnly: readOnly, Iterations: iterations,
		Salt: base64.StdEncoding.EncodeToString(salt), Hash: base64.StdEncoding.EncodeToString(h)}, nil
}

// Matches checks a password against the verifier in constant time.
func (c *Credential) Matches(password string) bool {
	salt, err1 := base64.StdEncoding.DecodeString(c.Salt)
	want, err2 := base64.StdEncoding.DecodeString(c.Hash)
	if err1 != nil || err2 != nil {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, password, salt, c.Iterations, hashLen)
	return err == nil && subtle.ConstantTimeCompare(got, want) == 1
}

// Store is the node's set of SFTP accounts, one per server, kept in a 0600 JSON file.
type Store struct {
	mu   sync.Mutex
	path string
	byID map[string]*Credential
}

func OpenStore(path string) (*Store, error) {
	s := &Store{path: path, byID: map[string]*Credential{}}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var list []Credential
	if err := json.Unmarshal(b, &list); err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	for i := range list {
		if list[i].validate() == nil {
			c := list[i]
			s.byID[c.ServerID] = &c
		}
	}
	return s, nil
}

func (s *Store) save() error {
	list := make([]Credential, 0, len(s.byID))
	for _, c := range s.byID {
		list = append(list, *c)
	}
	b, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// Put creates or replaces the account of c.ServerID. The last login is kept when only the password changes.
func (s *Store) Put(c Credential) error {
	if err := c.validate(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, o := range s.byID {
		if o.Username == c.Username && o.ServerID != c.ServerID {
			return ErrUsernameTaken
		}
	}
	prev, had := s.byID[c.ServerID]
	if had && prev.Username == c.Username {
		c.LastLogin, c.LastIP = prev.LastLogin, prev.LastIP
	}
	s.byID[c.ServerID] = &c
	if err := s.save(); err != nil {
		if had {
			s.byID[c.ServerID] = prev
		} else {
			delete(s.byID, c.ServerID)
		}
		return err
	}
	return nil
}

func (s *Store) Delete(serverID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev, ok := s.byID[serverID]
	if !ok {
		return nil
	}
	delete(s.byID, serverID)
	if err := s.save(); err != nil {
		s.byID[serverID] = prev
		return err
	}
	return nil
}

func (s *Store) Get(serverID string) (Credential, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.byID[serverID]
	if !ok {
		return Credential{}, false
	}
	return *c, true
}

func (s *Store) byUsername(name string) (Credential, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range s.byID {
		if c.Username == name {
			return *c, true
		}
	}
	return Credential{}, false
}

func (s *Store) recordLogin(serverID, ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c, ok := s.byID[serverID]; ok {
		c.LastLogin, c.LastIP = time.Now().UTC().Format(time.RFC3339), ip
		_ = s.save()
	}
}
