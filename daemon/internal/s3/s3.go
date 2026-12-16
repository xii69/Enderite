// Package s3 is a small S3-compatible client (AWS Signature V4, single and multipart upload) built on the standard
// library. It is used for backup destinations: AWS S3, MinIO, Cloudflare R2, Backblaze B2, Wasabi, ...
package s3

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"
)

// PartSize is the multipart part size and the threshold above which multipart is used. S3 allows at most 10 000
// parts, so objects up to ~625 GB work. (A variable so tests can use small parts.)
var PartSize int64 = 64 << 20

const maxRetries = 3

// Config describes one bucket. Credentials are supplied by the panel per job and never stored on the node.
type Config struct {
	Endpoint  string `json:"endpoint"` // "" = AWS; otherwise https://host[:port] (http only for private/loopback hosts)
	Region    string `json:"region"`
	Bucket    string `json:"bucket"`
	AccessKey string `json:"accessKey"`
	SecretKey string `json:"secretKey"`
	PathStyle bool   `json:"pathStyle"` // custom endpoints normally need path-style addressing
}

type Client struct {
	cfg  Config
	http *http.Client
	now  func() time.Time
	base *url.URL
}

// Validate checks a config without touching the network.
func (c Config) Validate() error {
	switch {
	case c.Bucket == "" || len(c.Bucket) > 255 || strings.ContainsAny(c.Bucket, "/ \t\n"):
		return errors.New("s3: invalid bucket name")
	case c.AccessKey == "" || c.SecretKey == "":
		return errors.New("s3: access key and secret key are required")
	case c.Region == "" || strings.ContainsAny(c.Region, "/ \t\n"):
		return errors.New("s3: region is required")
	}
	if c.Endpoint != "" {
		u, err := url.Parse(c.Endpoint)
		if err != nil || u.Host == "" || (u.Path != "" && u.Path != "/") || u.User != nil || u.RawQuery != "" {
			return errors.New("s3: endpoint must look like https://host[:port]")
		}
		if u.Scheme != "https" && !(u.Scheme == "http" && privateHost(u.Hostname())) {
			return errors.New("s3: endpoint must use https (plain http is accepted only for loopback, private-network and single-label host names)")
		}
	}
	return nil
}

func privateHost(h string) bool {
	if h == "localhost" || !strings.Contains(h, ".") && net.ParseIP(h) == nil {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast())
}

func New(cfg Config) (*Client, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	var base *url.URL
	if cfg.Endpoint != "" {
		base, _ = url.Parse(cfg.Endpoint)
	} else {
		base = &url.URL{Scheme: "https", Host: "s3." + cfg.Region + ".amazonaws.com"}
	}
	tr := &http.Transport{Proxy: http.ProxyFromEnvironment, ResponseHeaderTimeout: 2 * time.Minute, TLSHandshakeTimeout: 20 * time.Second, MaxIdleConns: 4}
	return &Client{cfg: cfg, http: &http.Client{Transport: tr}, now: time.Now, base: base}, nil
}

// ── Signature V4 ──────────────────────────────────────────────────────────────────────────────────────────────

func uriEncode(s string, encodeSlash bool) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '-', c == '_', c == '.', c == '~':
			b.WriteByte(c)
		case c == '/' && !encodeSlash:
			b.WriteByte(c)
		default:
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func hmacSHA256(key []byte, data string) []byte {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(data))
	return m.Sum(nil)
}

func canonicalQuery(q url.Values) string {
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		vs := append([]string{}, q[k]...)
		sort.Strings(vs)
		for _, v := range vs {
			parts = append(parts, uriEncode(k, true)+"="+uriEncode(v, true))
		}
	}
	return strings.Join(parts, "&")
}

// sign adds the Authorization header. Headers listed in `signed` (lower-case) must already be set on the request.
func sign(req *http.Request, cfg Config, payloadHash string, t time.Time) {
	amzDate := t.UTC().Format("20060102T150405Z")
	date := amzDate[:8]
	req.Header.Set("x-amz-date", amzDate)
	req.Header.Set("x-amz-content-sha256", payloadHash)

	names := []string{"host"}
	for k := range req.Header {
		lk := strings.ToLower(k)
		if lk == "range" || strings.HasPrefix(lk, "x-amz-") || lk == "content-md5" {
			names = append(names, lk)
		}
	}
	sort.Strings(names)
	var ch strings.Builder
	for _, n := range names {
		v := req.Host
		if n != "host" {
			v = strings.Join(strings.Fields(strings.Join(req.Header.Values(n), ",")), " ")
		}
		ch.WriteString(n + ":" + v + "\n")
	}
	signedHeaders := strings.Join(names, ";")
	// S3 encodes the path exactly once (no double encoding), so it is built from the decoded path.
	canon := strings.Join([]string{req.Method, uriEncode(req.URL.Path, false), canonicalQuery(req.URL.Query()), ch.String(), signedHeaders, payloadHash}, "\n")
	scope := date + "/" + cfg.Region + "/s3/aws4_request"
	sum := sha256.Sum256([]byte(canon))
	sts := "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + hex.EncodeToString(sum[:])
	k := hmacSHA256([]byte("AWS4"+cfg.SecretKey), date)
	k = hmacSHA256(k, cfg.Region)
	k = hmacSHA256(k, "s3")
	k = hmacSHA256(k, "aws4_request")
	sig := hex.EncodeToString(hmacSHA256(k, sts))
	req.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s", cfg.AccessKey, scope, signedHeaders, sig))
}

// ── requests ──────────────────────────────────────────────────────────────────────────────────────────────────

type s3Error struct {
	Status  int
	Code    string
	Message string
}

func (e *s3Error) Error() string {
	if e.Code != "" {
		return fmt.Sprintf("s3: %s (%s)", e.Message, e.Code)
	}
	return fmt.Sprintf("s3: HTTP %d", e.Status)
}

func parseError(resp *http.Response) error {
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	var x struct {
		Code    string `xml:"Code"`
		Message string `xml:"Message"`
	}
	_ = xml.Unmarshal(b, &x)
	if x.Message == "" {
		x.Message = http.StatusText(resp.StatusCode)
	}
	return &s3Error{Status: resp.StatusCode, Code: x.Code, Message: x.Message}
}

// target builds the URL for an object key ("" = the bucket itself).
func (c *Client) target(key string, q url.Values) *url.URL {
	u := *c.base
	if c.cfg.PathStyle || c.cfg.Endpoint != "" && !strings.Contains(c.cfg.Endpoint, "amazonaws.com") {
		u.Path = "/" + c.cfg.Bucket
		if key != "" {
			u.Path += "/" + key
		}
	} else {
		u.Host = c.cfg.Bucket + "." + u.Host
		u.Path = "/" + key
	}
	u.RawQuery = canonicalQuery(q)
	return &u
}

// do sends a signed request. body may be nil; for retries it must be re-creatable via newBody.
func (c *Client) do(ctx context.Context, method, key string, q url.Values, hdr map[string]string, payloadHash string, size int64, newBody func() io.Reader) (*http.Response, error) {
	var lastErr error
	for attempt := 0; attempt < maxRetries; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(attempt*attempt) * 500 * time.Millisecond):
			}
		}
		var body io.Reader
		if newBody != nil {
			body = newBody()
		}
		req, err := http.NewRequestWithContext(ctx, method, c.target(key, q).String(), body)
		if err != nil {
			return nil, err
		}
		if newBody != nil {
			req.ContentLength = size
		}
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		sign(req, c.cfg, payloadHash, c.now())
		resp, err := c.http.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode >= 500 {
			lastErr = parseError(resp)
			resp.Body.Close()
			continue
		}
		return resp, nil
	}
	return nil, lastErr
}

func emptyHash() string { s := sha256.Sum256(nil); return hex.EncodeToString(s[:]) }

func sumReader(r io.Reader) (string, error) {
	h := sha256.New()
	if _, err := io.Copy(h, r); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Check verifies credentials, region and bucket with a one-key listing.
func (c *Client) Check(ctx context.Context, prefix string) error {
	q := url.Values{"list-type": {"2"}, "max-keys": {"1"}}
	if prefix != "" {
		q.Set("prefix", prefix)
	}
	resp, err := c.do(ctx, http.MethodGet, "", q, nil, emptyHash(), 0, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return parseError(resp)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return nil
}

// Put uploads the whole file. `sha` is the file's SHA-256 (hex), already known to the caller.
func (c *Client) Put(ctx context.Context, key string, f *os.File, size int64, sha string, progress func(done, total int64)) error {
	if size <= PartSize {
		resp, err := c.do(ctx, http.MethodPut, key, nil, map[string]string{"content-type": "application/gzip"}, sha, size,
			func() io.Reader { return io.NewSectionReader(f, 0, size) })
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode/100 != 2 {
			return parseError(resp)
		}
		if progress != nil {
			progress(size, size)
		}
		return nil
	}
	return c.putMultipart(ctx, key, f, size, progress)
}

func (c *Client) putMultipart(ctx context.Context, key string, f *os.File, size int64, progress func(done, total int64)) error {
	resp, err := c.do(ctx, http.MethodPost, key, url.Values{"uploads": {""}}, map[string]string{"content-type": "application/gzip"}, emptyHash(), 0, nil)
	if err != nil {
		return err
	}
	var init struct {
		UploadID string `xml:"UploadId"`
	}
	if resp.StatusCode/100 != 2 {
		defer resp.Body.Close()
		return parseError(resp)
	}
	err = xml.NewDecoder(resp.Body).Decode(&init)
	resp.Body.Close()
	if err != nil || init.UploadID == "" {
		return errors.New("s3: unexpected response to CreateMultipartUpload")
	}
	abort := func() {
		ctx2, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if r, err := c.do(ctx2, http.MethodDelete, key, url.Values{"uploadId": {init.UploadID}}, nil, emptyHash(), 0, nil); err == nil {
			r.Body.Close()
		}
	}
	type part struct {
		N    int    `xml:"PartNumber"`
		ETag string `xml:"ETag"`
	}
	var parts []part
	for off, n := int64(0), 1; off < size; off, n = off+PartSize, n+1 {
		ln := int64(PartSize)
		if off+ln > size {
			ln = size - off
		}
		sum, err := sumReader(io.NewSectionReader(f, off, ln))
		if err != nil {
			abort()
			return err
		}
		o, l := off, ln
		r, err := c.do(ctx, http.MethodPut, key, url.Values{"partNumber": {fmt.Sprint(n)}, "uploadId": {init.UploadID}}, nil, sum, l,
			func() io.Reader { return io.NewSectionReader(f, o, l) })
		if err != nil {
			abort()
			return err
		}
		etag := r.Header.Get("ETag")
		if r.StatusCode/100 != 2 {
			err = parseError(r)
			r.Body.Close()
			abort()
			return err
		}
		r.Body.Close()
		parts = append(parts, part{N: n, ETag: etag})
		if progress != nil {
			progress(off+ln, size)
		}
	}
	var body bytes.Buffer
	body.WriteString("<CompleteMultipartUpload>")
	for _, p := range parts {
		fmt.Fprintf(&body, "<Part><PartNumber>%d</PartNumber><ETag>%s</ETag></Part>", p.N, xmlEscape(p.ETag))
	}
	body.WriteString("</CompleteMultipartUpload>")
	payload := body.Bytes()
	sum := sha256.Sum256(payload)
	r, err := c.do(ctx, http.MethodPost, key, url.Values{"uploadId": {init.UploadID}}, map[string]string{"content-type": "application/xml"}, hex.EncodeToString(sum[:]), int64(len(payload)),
		func() io.Reader { return bytes.NewReader(payload) })
	if err != nil {
		abort()
		return err
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	// S3 can answer 200 with an <Error> document when completion fails.
	if r.StatusCode/100 != 2 || bytes.Contains(b, []byte("<Error>")) {
		var x struct{ Code, Message string }
		_ = xml.Unmarshal(b, &x)
		abort()
		return &s3Error{Status: r.StatusCode, Code: x.Code, Message: x.Message}
	}
	return nil
}

func xmlEscape(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// Get streams an object into w.
func (c *Client) Get(ctx context.Context, key string, w io.Writer) (int64, error) {
	resp, err := c.do(ctx, http.MethodGet, key, nil, nil, emptyHash(), 0, nil)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return 0, parseError(resp)
	}
	return io.Copy(w, resp.Body)
}

// Delete removes an object; a missing object is not an error.
func (c *Client) Delete(ctx context.Context, key string) error {
	resp, err := c.do(ctx, http.MethodDelete, key, nil, nil, emptyHash(), 0, nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 && resp.StatusCode != 404 {
		return parseError(resp)
	}
	return nil
}
