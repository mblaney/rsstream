Benchmarks for storing feed images in holster, using the layout planned for the
rsstream server's media queue: each image resized to WebP, then stored as
`media/<id>/chunks/<idx>` and `media/<id>/meta`.

The production server has one core, so run each scenario pinned to a single
core, with data on ext4:

```
npm install
node fetch-images.js 200
UV_THREADPOOL_SIZE=1 taskset -c 0 node run.js --scenario=resize --images=200
UV_THREADPOOL_SIZE=1 taskset -c 0 node run.js --scenario=write --images=4000
```

`fetch-images.js` saves a sample of real images from rsstream's default feeds
to `data/images`. Scenarios reuse them to reach the requested count.

Options:

- `--scenario`: `resize` times resizing alone, `write` resizes the samples
  then stores the requested number of images through a host account with
  `secure` and `userLimit` on, recording heap and RSS every 50 images.
  `rebound` does the same while reading small nodes written at the start,
  and compares read latency in the 10 seconds after holster frees memory
  with the rest of the run.
- `--images`: how many images to resize or store.
- `--chunk-kb`: chunk size for stored images, 200 by default.
- `--hot`: how many small nodes `rebound` reads, 500 by default.

Holster frees memory as the heap nears Node's limit, so pass
`--max-old-space-size` to node to try different limits, for example
`node --max-old-space-size=600 run.js --scenario=write`.

`write` and `rebound` wait a minute before they start, for holster to load the
host's storage limit. Results are saved as JSON in `results/`.

`av-memory.js` stores one large audio or video file through the server's
media queue, served locally, and reports how long it took and peak memory.
Run it with production's single core and heap limit, giving the size in MB,
300 by default:

```
taskset -c 0 node --max-old-space-size=600 av-memory.js 300
```

It needs holster 3.1.1 or later, which checks memory every second. With
3.1.0's 30 second check a 300MB file runs out of heap.
