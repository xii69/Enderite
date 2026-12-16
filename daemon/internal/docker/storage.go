package docker

import (
	"context"
	"net/url"
	"sort"
	"time"
)

// ImageUse is one image and the space it takes.
type ImageUse struct {
	ID         string   `json:"id"`
	Tags       []string `json:"tags"`
	Bytes      int64    `json:"bytes"` // size of the image (layers shared with other images are included)
	Shared     int64    `json:"sharedBytes"`
	Containers int      `json:"containers"` // containers that use it (any state)
	Created    int64    `json:"created"`
}

// DiskUse is Docker's own account of its disk use (the same numbers as `docker system df`).
type DiskUse struct {
	LayersBytes           int64      `json:"layersBytes"` // all image layers, shared layers once
	Images                []ImageUse `json:"images"`      // largest first, at most 30
	ImageCount            int        `json:"imageCount"`
	UnusedImageBytes      int64      `json:"unusedImageBytes"`   // images no container uses: an upper bound of what removing them frees
	DanglingImageBytes    int64      `json:"danglingImageBytes"` // untagged leftovers: safe to remove
	ContainerCount        int        `json:"containerCount"`
	ContainerWritableByte int64      `json:"containerWritableBytes"` // what containers wrote outside their volumes
	VolumeCount           int        `json:"volumeCount"`
	VolumeBytes           int64      `json:"volumeBytes"`
	BuildCacheBytes       int64      `json:"buildCacheBytes"`
	BuildCacheReclaimable int64      `json:"buildCacheReclaimable"`
}

// DiskUsage reads /system/df. On a busy engine this can take a while, so the caller supplies the deadline.
func (c *Client) DiskUsage(ctx context.Context) (*DiskUse, error) {
	var df struct {
		LayersSize int64 `json:"LayersSize"`
		Images     []struct {
			ID         string   `json:"Id"`
			RepoTags   []string `json:"RepoTags"`
			Size       int64    `json:"Size"`
			SharedSize int64    `json:"SharedSize"`
			Containers int      `json:"Containers"`
			Created    int64    `json:"Created"`
		} `json:"Images"`
		Containers []struct {
			SizeRw int64 `json:"SizeRw"`
		} `json:"Containers"`
		Volumes []struct {
			UsageData *struct {
				Size int64 `json:"Size"`
			} `json:"UsageData"`
		} `json:"Volumes"`
		BuildCache []struct {
			InUse bool  `json:"InUse"`
			Size  int64 `json:"Size"`
		} `json:"BuildCache"`
	}
	if _, err := c.do(ctx, c.long, "GET", "/system/df", nil, &df); err != nil {
		return nil, err
	}
	u := &DiskUse{LayersBytes: df.LayersSize, ImageCount: len(df.Images), ContainerCount: len(df.Containers), VolumeCount: len(df.Volumes)}
	for _, im := range df.Images {
		tags := []string{}
		for _, t := range im.RepoTags {
			if t != "<none>:<none>" {
				tags = append(tags, t)
			}
		}
		if im.Containers == 0 {
			u.UnusedImageBytes += im.Size - im.SharedSize
			if len(tags) == 0 {
				u.DanglingImageBytes += im.Size - im.SharedSize
			}
		}
		u.Images = append(u.Images, ImageUse{ID: im.ID, Tags: tags, Bytes: im.Size, Shared: im.SharedSize, Containers: im.Containers, Created: im.Created})
	}
	sort.Slice(u.Images, func(i, j int) bool { return u.Images[i].Bytes > u.Images[j].Bytes })
	if len(u.Images) > 30 {
		u.Images = u.Images[:30]
	}
	for _, ct := range df.Containers {
		u.ContainerWritableByte += ct.SizeRw
	}
	for _, v := range df.Volumes {
		if v.UsageData != nil && v.UsageData.Size > 0 {
			u.VolumeBytes += v.UsageData.Size
		}
	}
	for _, b := range df.BuildCache {
		u.BuildCacheBytes += b.Size
		if !b.InUse {
			u.BuildCacheReclaimable += b.Size
		}
	}
	return u, nil
}

// PruneDanglingImages removes untagged images no container uses and returns the bytes freed.
func (c *Client) PruneDanglingImages(ctx context.Context) (int64, error) {
	var r struct{ SpaceReclaimed int64 }
	f := url.QueryEscape(`{"dangling":["true"]}`)
	if _, err := c.do(ctx, c.long, "POST", "/images/prune?filters="+f, nil, &r); err != nil {
		return 0, err
	}
	return r.SpaceReclaimed, nil
}

// PruneBuildCache removes build cache nothing is using and returns the bytes freed.
func (c *Client) PruneBuildCache(ctx context.Context) (int64, error) {
	var r struct{ SpaceReclaimed int64 }
	if _, err := c.do(ctx, c.long, "POST", "/build/prune?all=true", nil, &r); err != nil {
		return 0, err
	}
	return r.SpaceReclaimed, nil
}

// storageTimeout bounds one df/prune call.
const StorageTimeout = 3 * time.Minute
