package main

import (
	"encoding/json"
	"os"
)

type rotatedSecret struct {
	NodeID string `json:"nodeId"`
	Secret string `json:"secret"`
}

// loadRotatedSecret returns the secret saved by a rotation, if it belongs to this node.
func loadRotatedSecret(path, nodeID string) (string, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	var r rotatedSecret
	if json.Unmarshal(b, &r) != nil || r.NodeID != nodeID || len(r.Secret) < 32 {
		return "", false
	}
	return r.Secret, true
}

func saveRotatedSecret(path, nodeID, secret string) error {
	b, _ := json.Marshal(rotatedSecret{NodeID: nodeID, Secret: secret})
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
