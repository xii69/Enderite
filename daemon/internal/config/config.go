// Package config loads the daemon configuration file.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
)

type Config struct {
	NodeID string `json:"nodeId"`
	// Secret is the shared HMAC secret issued by the panel when the node was created.
	Secret string `json:"secret"`
	// Listen is the address the daemon binds to. Defaults to loopback: a remote node must opt in explicitly.
	Listen string `json:"listen"`
	// TLS: when true, the daemon serves HTTPS using CertFile/KeyFile (auto-generated and self-signed if absent).
	TLS      bool   `json:"tls"`
	CertFile string `json:"certFile"`
	KeyFile  string `json:"keyFile"`
	// DataRoot is the only directory tree the daemon may read or write on behalf of servers.
	DataRoot     string `json:"dataRoot"`
	DockerSocket string `json:"dockerSocket"`
	// ContainerUser is the uid:gid Minecraft containers run as. Default: the daemon's own user (or 1000:1000 if root).
	ContainerUser string `json:"containerUser"`
	// ExtraDownloadHosts extends the built-in allowlist of hosts server software may be downloaded from.
	ExtraDownloadHosts []string `json:"extraDownloadHosts"`
	// AllowInsecureDownloads permits http:// downloads. Development/testing only.
	AllowInsecureDownloads bool `json:"allowInsecureDownloads"`
	// JavaBaseOverride points the Java vendors' API origins ("corretto", "temurin") at another server. Honoured only
	// together with allowInsecureDownloads, i.e. in tests.
	JavaBaseOverride map[string]string `json:"javaBaseOverride"`
	// SelfUpdate lets the panel push a signed daemon binary that replaces this one. It needs the binary's directory
	// to be writable by the daemon user, which is why it is off by default (the installer keeps the binary root-owned
	// and updates it itself). Remote nodes enrolled by `enderite-daemon enroll` turn it on.
	SelfUpdate bool `json:"selfUpdate"`
	// ReleaseKeysDir holds the *.pub Ed25519 keys whose signatures are accepted for updates.
	ReleaseKeysDir string `json:"releaseKeysDir"`
	// Quota is "off" (default: the disk limit is only checked) or "loop" (hard limit: every server's data directory is its
	// own size-limited ext4 filesystem, managed by the root `quotad` service reached over QuotaSocket).
	Quota       string `json:"quota"`
	QuotaSocket string `json:"quotaSocket"`
	// SFTPListen turns on the built-in SFTP service ("0.0.0.0:2022"). Empty (the default) keeps it off. Only the
	// per-server accounts that the panel creates can sign in, and each sees nothing but its own server's folder.
	SFTPListen string `json:"sftpListen"`
}

func Load(path string) (*Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read config: %w", err)
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	if c.Listen == "" {
		c.Listen = "127.0.0.1:8443"
	}
	if c.DataRoot == "" {
		c.DataRoot = "/var/lib/enderite"
	}
	if c.DockerSocket == "" {
		c.DockerSocket = "/var/run/docker.sock"
	}
	if c.QuotaSocket == "" {
		c.QuotaSocket = "/run/enderite/quota.sock"
	}
	if c.ReleaseKeysDir == "" {
		c.ReleaseKeysDir = "/etc/enderite/release-keys"
	}
	return &c, c.Validate()
}

func (c *Config) Validate() error {
	if c.NodeID == "" {
		return errors.New("config: nodeId is required")
	}
	if len(c.Secret) < 32 {
		return errors.New("config: secret must be at least 32 characters")
	}
	return nil
}
