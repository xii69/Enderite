// Package pflate compresses with several cores and still produces one ordinary deflate (and gzip) stream that any tool can
// read. The input is cut into blocks, each block is compressed on its own and flushed to a byte boundary, and the results are
// written out in order. The price is a slightly larger result (back-references do not cross a block), well under one percent.
package pflate

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
	"runtime"
	"sync"
)

const blockSize = 1 << 20

// Workers leaves at least one core to the game servers and never takes more than four. 1 means "compress in the caller".
func Workers() int { return max(1, min(4, runtime.NumCPU()-1)) }

var errClosed = errors.New("pflate: write after close")

type block struct {
	out  bytes.Buffer
	err  error
	done chan struct{}
}

// Writer is a parallel raw deflate writer. It is not safe for concurrent use; Close must be called.
type Writer struct {
	w       io.Writer
	level   int
	workers int
	buf     []byte
	queue   []*block
	err     error
	closed  bool
}

var (
	inputs = sync.Pool{New: func() any { b := make([]byte, 0, blockSize); return &b }}
	comps  sync.Map // level -> *sync.Pool of *flate.Writer
)

// NewWriter returns a writer at the given flate level using workers goroutines.
func NewWriter(w io.Writer, level, workers int) *Writer {
	return &Writer{w: w, level: level, workers: max(1, workers)}
}

func compressor(level int, out io.Writer) (*flate.Writer, *sync.Pool, error) {
	v, _ := comps.LoadOrStore(level, &sync.Pool{})
	p := v.(*sync.Pool)
	if fw, ok := p.Get().(*flate.Writer); ok {
		fw.Reset(out)
		return fw, p, nil
	}
	fw, err := flate.NewWriter(out, level)
	return fw, p, err
}

func (z *Writer) Write(p []byte) (int, error) {
	if z.closed {
		return 0, errClosed
	}
	n := 0
	for len(p) > 0 && z.err == nil {
		if z.buf == nil {
			z.buf = (*inputs.Get().(*[]byte))[:0]
		}
		c := copy(z.buf[len(z.buf):blockSize], p)
		z.buf = z.buf[:len(z.buf)+c]
		p, n = p[c:], n+c
		if len(z.buf) == blockSize {
			z.dispatch()
		}
	}
	return n, z.err
}

// dispatch starts compressing the collected input and writes whatever is finished once all workers are busy.
func (z *Writer) dispatch() {
	in := z.buf
	z.buf = nil
	b := &block{done: make(chan struct{})}
	compress := func() {
		defer close(b.done)
		fw, pool, err := compressor(z.level, &b.out)
		if err == nil {
			if _, err = fw.Write(in); err == nil {
				err = fw.Flush()
			}
			pool.Put(fw)
		}
		b.err = err
		in = in[:0]
		inputs.Put(&in)
	}
	if z.workers == 1 {
		compress()
	} else {
		go compress()
	}
	z.queue = append(z.queue, b)
	for len(z.queue) >= z.workers {
		z.drainOne()
	}
}

func (z *Writer) drainOne() {
	b := z.queue[0]
	z.queue = z.queue[1:]
	<-b.done
	if z.err != nil {
		return
	}
	if z.err = b.err; z.err == nil {
		_, z.err = z.w.Write(b.out.Bytes())
	}
}

// Close writes what is left and ends the stream. It does not close the underlying writer.
func (z *Writer) Close() error {
	if z.closed {
		return z.err
	}
	z.closed = true
	if len(z.buf) > 0 && z.err == nil {
		z.dispatch()
	}
	for len(z.queue) > 0 {
		z.drainOne()
	}
	if z.err == nil {
		_, z.err = z.w.Write([]byte{0x03, 0x00}) // an empty final block
	}
	return z.err
}

// GzipWriter is Writer with the gzip header and checksum around it: one gzip member, like gzip.NewWriter makes.
type GzipWriter struct {
	z    *Writer
	w    io.Writer
	crc  uint32
	size uint32
	head bool
}

// NewGzipWriter compresses at the default level.
func NewGzipWriter(w io.Writer, workers int) *GzipWriter {
	return &GzipWriter{z: NewWriter(w, flate.DefaultCompression, workers), w: w}
}

func (g *GzipWriter) header() error {
	if g.head {
		return nil
	}
	g.head = true
	_, err := g.w.Write([]byte{0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255})
	return err
}

func (g *GzipWriter) Write(p []byte) (int, error) {
	if err := g.header(); err != nil {
		return 0, err
	}
	n, err := g.z.Write(p)
	g.crc = crc32.Update(g.crc, crc32.IEEETable, p[:n])
	g.size += uint32(n)
	return n, err
}

// Close ends the stream. It does not close the underlying writer.
func (g *GzipWriter) Close() error {
	if err := g.header(); err != nil {
		return err
	}
	if err := g.z.Close(); err != nil {
		return err
	}
	var tail [8]byte
	binary.LittleEndian.PutUint32(tail[:4], g.crc)
	binary.LittleEndian.PutUint32(tail[4:], g.size)
	_, err := g.w.Write(tail[:])
	return err
}
