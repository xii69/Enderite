// Package auth implements the panel→daemon request authentication.
package auth

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"hash"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	HeaderNode      = "X-Enderite-Node"
	HeaderTimestamp = "X-Enderite-Timestamp"
	HeaderNonce     = "X-Enderite-Nonce"
	HeaderSignature = "X-Enderite-Signature"
	// HeaderBodyHash declares the sha256 of a streamed upload body. It is only honoured for PUT …/jar, PUT …/files/upload, PUT …/backups/{id}/upload and PUT /v1/update/daemon. The signature
	// covers the declared hash and the daemon verifies the streamed bytes against it (see HashedBody).
	HeaderBodyHash = "X-Enderite-Body-Hash"

	MaxSkew     = 60 * time.Second
	MaxBodySize = 10 << 20
	MaxUpload   = 1 << 30
	// MaxBackupUpload bounds a backup archive sent node-to-node during a server transfer.
	MaxBackupUpload = int64(64) << 30
)

// SigningString must stay byte-for-byte identical to the API's signingString().
func SigningString(method, pathAndQuery, ts, nonce string, body []byte) string {
	h := sha256.Sum256(body)
	return SigningStringHash(method, pathAndQuery, ts, nonce, hex.EncodeToString(h[:]))
}

func SigningStringHash(method, pathAndQuery, ts, nonce, bodySHA256 string) string {
	return strings.Join([]string{strings.ToUpper(method), pathAndQuery, ts, nonce, bodySHA256}, "\n")
}

func Sign(secret, method, pathAndQuery, ts, nonce string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(SigningString(method, pathAndQuery, ts, nonce, body)))
	return hex.EncodeToString(m.Sum(nil))
}

func SignHash(secret, method, pathAndQuery, ts, nonce, bodySHA256 string) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(SigningStringHash(method, pathAndQuery, ts, nonce, bodySHA256)))
	return hex.EncodeToString(m.Sum(nil))
}

// HashedBody wraps a streamed request body and lets the handler confirm, after reading it fully, that it matches the
// hash covered by the request signature. Handlers MUST call Check before trusting the data.
type HashedBody struct {
	r        io.Reader
	h        hash.Hash
	declared string
	n        int64
}

func (b *HashedBody) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	b.h.Write(p[:n])
	b.n += int64(n)
	return n, err
}

func (b *HashedBody) Close() error { return nil }

func (b *HashedBody) Size() int64 { return b.n }

func (b *HashedBody) Check() error {
	if got := hex.EncodeToString(b.h.Sum(nil)); got != b.declared {
		return fmt.Errorf("body hash mismatch")
	}
	return nil
}

type ctxKey struct{}

// BodyFrom returns the HashedBody of an authenticated streaming upload, if any.
func BodyFrom(r *http.Request) *HashedBody {
	b, _ := r.Context().Value(ctxKey{}).(*HashedBody)
	return b
}

type nonceCache struct {
	mu   sync.Mutex
	seen map[string]time.Time
	// swept is when expired nonces were last dropped: going through all of them on every request grows with the traffic.
	swept time.Time
}

func (n *nonceCache) useOnce(nonce string, now time.Time) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if now.Sub(n.swept) > 10*time.Second || now.Before(n.swept) {
		n.swept = now
		for k, exp := range n.seen {
			if now.After(exp) {
				delete(n.seen, k)
			}
		}
	}
	if exp, dup := n.seen[nonce]; dup && !now.After(exp) {
		return false
	}
	n.seen[nonce] = now.Add(2 * MaxSkew)
	return true
}

type Authenticator struct {
	NodeID string
	Secret string
	Now    func() time.Time
	nonces nonceCache
	mu     sync.RWMutex
}

// SetSecret replaces the shared secret (secret rotation). Requests signed with the old one stop verifying at once.
func (a *Authenticator) SetSecret(s string) { a.mu.Lock(); a.Secret = s; a.mu.Unlock() }

func (a *Authenticator) secret() string { a.mu.RLock(); defer a.mu.RUnlock(); return a.Secret }

func New(nodeID, secret string) *Authenticator {
	return &Authenticator{NodeID: nodeID, Secret: secret, Now: time.Now, nonces: nonceCache{seen: map[string]time.Time{}}}
}

// Verify checks a request. For ordinary requests the (size-limited) body is buffered and restored onto r.Body.
// For streamed uploads (PUT …/jar with a declared body hash) it returns a HashedBody and the body is NOT buffered.
func (a *Authenticator) Verify(r *http.Request) (*HashedBody, error) {
	if r.Header.Get(HeaderNode) != a.NodeID {
		return nil, fmt.Errorf("unknown node")
	}
	ts, nonce, sig := r.Header.Get(HeaderTimestamp), r.Header.Get(HeaderNonce), r.Header.Get(HeaderSignature)
	if ts == "" || nonce == "" || sig == "" || len(nonce) < 16 || len(nonce) > 128 {
		return nil, fmt.Errorf("missing authentication headers")
	}
	sec, err := strconv.ParseInt(ts, 10, 64)
	if err != nil {
		return nil, fmt.Errorf("bad timestamp")
	}
	now := a.Now()
	if d := now.Sub(time.Unix(sec, 0)); d > MaxSkew || d < -MaxSkew {
		return nil, fmt.Errorf("timestamp outside allowed window")
	}

	var want string
	var streamed *HashedBody
	if declared := strings.ToLower(r.Header.Get(HeaderBodyHash)); declared != "" {
		backupUpload := strings.Contains(r.URL.Path, "/backups/") && strings.HasSuffix(r.URL.Path, "/upload")
		if r.Method != http.MethodPut || !(strings.HasSuffix(r.URL.Path, "/jar") || strings.HasSuffix(r.URL.Path, "/files/upload") || backupUpload || r.URL.Path == "/v1/update/daemon") || len(declared) != 64 {
			return nil, fmt.Errorf("streamed bodies are only allowed for PUT /jar, PUT /files/upload, PUT /backups/{id}/upload and PUT /v1/update/daemon")
		}
		limit := int64(MaxUpload)
		if backupUpload {
			limit = MaxBackupUpload
		}
		want = SignHash(a.secret(), r.Method, r.URL.RequestURI(), ts, nonce, declared)
		streamed = &HashedBody{r: io.LimitReader(r.Body, limit+1), h: sha256.New(), declared: declared}
	} else {
		body, err := io.ReadAll(io.LimitReader(r.Body, MaxBodySize+1))
		if err != nil || len(body) > MaxBodySize {
			return nil, fmt.Errorf("body too large or unreadable")
		}
		want = Sign(a.secret(), r.Method, r.URL.RequestURI(), ts, nonce, body)
		r.Body = io.NopCloser(bytes.NewReader(body))
	}
	// Compare in constant time before consuming the nonce so forged requests can't burn nonces.
	if !hmac.Equal([]byte(want), []byte(sig)) {
		return nil, fmt.Errorf("invalid signature")
	}
	if !a.nonces.useOnce(nonce, now) {
		return nil, fmt.Errorf("replayed request")
	}
	if streamed != nil {
		r.Body = streamed
	}
	return streamed, nil
}

// Middleware rejects unauthenticated requests with a generic 401 (no detail leaks to unauthenticated callers).
func (a *Authenticator) Middleware(next http.Handler, logf func(string, ...any)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hb, err := a.Verify(r)
		if err != nil {
			logf("auth rejected from %s: %v", r.RemoteAddr, err)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			return
		}
		if hb != nil {
			r = r.WithContext(context.WithValue(r.Context(), ctxKey{}, hb))
		}
		next.ServeHTTP(w, r)
	})
}
