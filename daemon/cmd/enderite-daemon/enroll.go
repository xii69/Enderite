package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/xii69/enderite/daemon/internal/tlsutil"
)

// runEnroll registers this machine with a panel using a one-time token (created in the panel under Nodes → Enrol a node).
// The daemon generates its own secret and certificate, so the secret never has to be copied by hand. The panel pins the
// certificate fingerprint it receives. The config file is written only after the panel accepted the enrolment.
func runEnroll(args []string) int {
	fs := flag.NewFlagSet("enroll", flag.ContinueOnError)
	panel := fs.String("panel", "", "panel URL, e.g. https://panel.example.com")
	token := fs.String("token", os.Getenv("ENDERITE_ENROLL_TOKEN"), "one-time enrolment token (or env ENDERITE_ENROLL_TOKEN)")
	cfgPath := fs.String("config", "/etc/enderite/daemon.json", "where to write the daemon config")
	listen := fs.String("listen", "0.0.0.0:8443", "address the daemon will listen on")
	address := fs.String("address", "", "host name or IP the panel uses to reach this node (required)")
	dataRoot := fs.String("data-root", "/var/lib/enderite", "data directory")
	panelPin := fs.String("panel-fingerprint", "", "SHA-256 fingerprint (hex) of the panel's TLS certificate, for self-signed panels")
	insecure := fs.Bool("allow-insecure-panel", false, "allow http:// panel URLs (the new secret then travels unencrypted: testing only)")
	selfUpdate := fs.Bool("self-update", false, "let the panel push signed daemon updates (the binary's directory must be writable by the daemon user)")
	keysDir := fs.String("release-keys", "/etc/enderite/release-keys", "directory with the trusted release public keys")
	name := fs.String("name", "", "optional node name override (default: the name chosen in the panel)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	fail := func(format string, a ...any) int { fmt.Fprintf(os.Stderr, "enroll: "+format+"\n", a...); return 1 }
	if *panel == "" || *token == "" || *address == "" {
		return fail("-panel, -token and -address are required")
	}
	u, err := url.Parse(strings.TrimRight(*panel, "/"))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return fail("-panel must be an http(s) URL")
	}
	if u.Scheme == "http" && !*insecure {
		return fail("the panel URL is http://: the new node secret would cross the network unencrypted. Use https:// (with -panel-fingerprint for a self-signed panel) or pass -allow-insecure-panel for a test")
	}
	if _, err := os.Stat(*cfgPath); err == nil {
		return fail("%s already exists; refusing to overwrite an existing node configuration", *cfgPath)
	}
	host, portStr, err := net.SplitHostPort(*listen)
	port, perr := strconv.Atoi(portStr)
	if err != nil || perr != nil || port < 1 || port > 65535 {
		return fail("-listen must be host:port")
	}
	_ = host

	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return fail("%v", err)
	}
	secret := hex.EncodeToString(raw)
	certFile, keyFile := filepath.Join(filepath.Dir(*cfgPath), "daemon.crt"), filepath.Join(filepath.Dir(*cfgPath), "daemon.key")
	if err := os.MkdirAll(filepath.Dir(*cfgPath), 0o750); err != nil {
		return fail("%v", err)
	}
	cert, err := tlsutil.LoadOrCreate(certFile, keyFile, []string{"localhost", "127.0.0.1", *address})
	if err != nil {
		return fail("certificate: %v", err)
	}
	fp, _ := tlsutil.Fingerprint(cert)

	body, _ := json.Marshal(map[string]any{"token": *token, "secret": secret, "address": *address, "port": port, "scheme": "https", "tlsFingerprint": fp, "version": version, "arch": runtime.GOARCH, "name": *name})
	client := &http.Client{Timeout: 30 * time.Second}
	if u.Scheme == "https" && *panelPin != "" {
		want := strings.ToLower(strings.ReplaceAll(*panelPin, ":", ""))
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true, // verification is replaced by the pin below
			VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
				if len(raw) == 0 {
					return errors.New("no certificate")
				}
				sum := sha256.Sum256(raw[0])
				if hex.EncodeToString(sum[:]) != want {
					return errors.New("the panel's certificate does not match -panel-fingerprint")
				}
				return nil
			},
		}}
	}
	resp, err := client.Post(u.String()+"/api/v1/nodes/enroll", "application/json", bytes.NewReader(body))
	if err != nil {
		return fail("could not reach the panel: %v", err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<16))
	if resp.StatusCode != 200 && resp.StatusCode != 201 {
		return fail("the panel refused the enrolment (%d): %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}
	var out struct {
		NodeID string `json:"nodeId"`
		Name   string `json:"name"`
	}
	if json.Unmarshal(data, &out) != nil || out.NodeID == "" {
		return fail("unexpected answer from the panel: %s", strings.TrimSpace(string(data)))
	}
	cfg := map[string]any{"nodeId": out.NodeID, "secret": secret, "listen": *listen, "tls": true, "certFile": certFile, "keyFile": keyFile, "dataRoot": *dataRoot, "selfUpdate": *selfUpdate, "releaseKeysDir": *keysDir}
	b, _ := json.MarshalIndent(cfg, "", "  ")
	if err := os.WriteFile(*cfgPath, b, 0o640); err != nil {
		return fail("the panel accepted the node but the config could not be written (%v); remove the node in the panel and retry", err)
	}
	fmt.Printf("Enrolled as node %q (%s).\nConfig written to %s. Certificate fingerprint pinned by the panel: %s\nStart the daemon: enderite-daemon -config %s\n", out.Name, out.NodeID, *cfgPath, fp, *cfgPath)
	return 0
}
