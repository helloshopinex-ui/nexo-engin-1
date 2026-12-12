Untitled scene — exported from Nexo Engine

Contents
  index.html   Player shell
  player.js    Nexo Player runtime (WebGL2 + WebGPU where available)
  scene.json   Serialised scene document
  assets/      Referenced project assets

Running
  ES modules and fetch() require an http(s) origin.
  From this folder run:  python3 -m http.server 8080
  Then open:             http://localhost:8080

Hosting
  Upload the folder contents to any static host (S3 + CloudFront, Netlify, Vercel, GitHub Pages).
  Serve with correct MIME types; .js must be application/javascript.

Exported 2026-12-04T16:28:09.322Z
Nexo Engine build · scene schema v1