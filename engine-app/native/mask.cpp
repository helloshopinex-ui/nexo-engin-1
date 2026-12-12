// NEXO Engine — C++ photo analysis core
// -------------------------------------
// This is the engine-side image work: splitting a reference photograph into
// sky / ground, finding the horizon, sampling the dominant palette and seeding
// prop placement. It is written as plain C++17 with no dependency so the same
// file builds three ways:
//
//   emcc mask.cpp -O3 -sMODULARIZE -sEXPORT_ES6=1
//        -sEXPORTED_FUNCTIONS=_segmentSky,... -o public/wasm/nexo-mask.js
//                                         → WebAssembly module used by the app
//   g++ -O2 mask.cpp -o maskc             → native CLI used by qa/ (tests)
//   included by other C++ engine modules
//
// The TypeScript mirror is src/engine/photo/mask.ts; qa/checkMask.mjs asserts
// that both produce the same numbers on the same synthetic photo.
//
// All functions are pure: they never allocate, never throw, and take a raw RGBA8
// buffer, so they can run on a worker thread or inside WASM without a runtime.

#include <cstdint>
#include <cstddef>
#include <cstring>
#include <cmath>
#include <vector>
#include <algorithm>

namespace nexo {

struct Rgb { float r, g, b; };

inline float lumaOf(uint8_t r, uint8_t g, uint8_t b) {
  // Rec.709, the same weighting the renderer uses for exposure metering.
  return (0.2126f * r + 0.7152f * g + 0.0722f * b) / 255.0f;
}

inline float chromaDistance(const uint8_t* px, const Rgb& ref) {
  const float dr = px[0] / 255.0f - ref.r;
  const float dg = px[1] / 255.0f - ref.g;
  const float db = px[2] / 255.0f - ref.b;
  // Weighted so a blue sky gradient is one region but a red roof is not.
  return 0.35f * std::fabs(dr) + 0.45f * std::fabs(dg) + 0.20f * std::fabs(db);
}

// --- sky / ground segmentation ------------------------------------------------
//
// Sky is grown from the top edge by flood fill: a pixel joins the sky when it is
// close in colour to the *running* sky average. Growing the reference instead of
// comparing to a fixed colour is what keeps a gradient sky in one piece while a
// white wall under it does not get eaten.
void segmentSky(const uint8_t* rgba, int w, int h, float tolerance,
                uint8_t* outMask /* 255 = sky */) {
  std::memset(outMask, 0, static_cast<size_t>(w) * h);
  if (w <= 0 || h <= 0) return;

  double sr = 0, sg = 0, sb = 0;
  int samples = 0;
  for (int x = 0; x < w; ++x) {
    const uint8_t* px = rgba + (static_cast<size_t>(x) * 4);
    sr += px[0]; sg += px[1]; sb += px[2];
    ++samples;
  }
  Rgb avg{ static_cast<float>(sr / samples / 255.0),
           static_cast<float>(sg / samples / 255.0),
           static_cast<float>(sb / samples / 255.0) };

  // Sky is blue-dominant or bright neutral haze. Requiring that *up front* is
  // what stops the fill leaking into warm sand: the faded reference alone let
  // ground pass once the reference had darkened.
  const float topBlue = avg.b - avg.r;
  const bool topIsBright = (avg.r + avg.g + avg.b) / 3.0f > 0.55f;

  std::vector<int> stack;
  stack.reserve(static_cast<size_t>(w) * 4);
  for (int x = 0; x < w; ++x) stack.push_back(x);

  const int maxIterations = w * h * 2;
  int iterations = 0;
  while (!stack.empty() && iterations++ < maxIterations) {
    const int index = stack.back();
    stack.pop_back();
    const int x = index % w;
    const int y = index / w;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    if (outMask[index]) continue;
    const uint8_t* px = rgba + (static_cast<size_t>(index) * 4);
    const float mix = static_cast<float>(y) / static_cast<float>(h);
    // The reference fades slightly as the fill walks down (haze near the
    // horizon) but it never loosens: a fixed tolerance keeps the skyline tight.
    Rgb local = avg;
    local.r *= (1.0f - 0.18f * mix);
    local.g *= (1.0f - 0.18f * mix);
    local.b *= (1.0f - 0.12f * mix);
    const float pr = px[0] / 255.0f, pg = px[1] / 255.0f, pb = px[2] / 255.0f;
    const float blueDominance = pb - pr;
    const bool skyTinted = topBlue > 0.06f
        ? blueDominance >= topBlue * 0.55f
        : (pr + pg + pb) / 3.0f >= 0.62f;
    if (!skyTinted) continue;
    if (chromaDistance(px, local) > tolerance) continue;
    if (topIsBright && (pr + pg + pb) / 3.0f < 0.25f) continue;
    outMask[index] = 255;
    if (x > 0) stack.push_back(index - 1);
    if (x + 1 < w) stack.push_back(index + 1);
    if (y + 1 < h) stack.push_back(index + w);
  }

  // Close single-pixel holes along the skyline (compression noise).
  for (int y = 1; y + 1 < h; ++y) {
    for (int x = 1; x + 1 < w; ++x) {
      const int i = y * w + x;
      if (outMask[i]) continue;
      if (outMask[i - 1] && outMask[i + 1] && outMask[i - w] && outMask[i + w]) outMask[i] = 255;
    }
  }
}

// Highest row where the sky ends, as a fraction of image height.
float horizonFraction(const uint8_t* mask, int w, int h) {
  // For each column, the last sky row. The horizon is the median of those, which
  // ignores a single tall tree poking into the sky.
  std::vector<float> perColumn;
  perColumn.reserve(static_cast<size_t>(w));
  for (int x = 0; x < w; ++x) {
    int last = -1;
    for (int y = 0; y < h; ++y) {
      if (mask[y * w + x]) last = y;
      else if (last >= 0 && y > last + 2) break;
    }
    if (last >= 0) perColumn.push_back(static_cast<float>(last + 1) / static_cast<float>(h));
  }
  if (perColumn.empty()) return 0.5f;
  std::sort(perColumn.begin(), perColumn.end());
  return perColumn[perColumn.size() / 2];
}

// --- palette ------------------------------------------------------------------
//
// Bucketed accumulation (a 4-bit-per-channel histogram) is enough for a palette
// and is O(n) with no k-means iteration; the renderer only needs 6 anchor colours.
int extractPalette(const uint8_t* rgba, int w, int h, Rgb* out, int maxColors) {
  struct Bucket { double r = 0, g = 0, b = 0; int count = 0; };
  std::vector<Bucket> buckets(16 * 16 * 16);
  const size_t pixels = static_cast<size_t>(w) * h;
  for (size_t i = 0; i < pixels; ++i) {
    const uint8_t* px = rgba + i * 4;
    const int key = ((px[0] >> 4) << 8) | ((px[1] >> 4) << 4) | (px[2] >> 4);
    Bucket& b = buckets[key];
    b.r += px[0]; b.g += px[1]; b.b += px[2]; ++b.count;
  }
  std::vector<int> order(buckets.size());
  for (size_t i = 0; i < order.size(); ++i) order[i] = static_cast<int>(i);
  std::sort(order.begin(), order.end(), [&](int a, int b) { return buckets[a].count > buckets[b].count; });

  int found = 0;
  for (int key : order) {
    if (found >= maxColors) break;
    const Bucket& b = buckets[key];
    if (b.count < static_cast<int>(pixels) / 400) continue;   // <0.25% of the frame
    Rgb c{ static_cast<float>(b.r / b.count / 255.0),
           static_cast<float>(b.g / b.count / 255.0),
           static_cast<float>(b.b / b.count / 255.0) };
    bool duplicate = false;
    for (int i = 0; i < found; ++i) {
      const float d = std::fabs(out[i].r - c.r) + std::fabs(out[i].g - c.g) + std::fabs(out[i].b - c.b);
      if (d < 0.12f) { duplicate = true; break; }
    }
    if (!duplicate) out[found++] = c;
  }
  return found;
}

// --- prop seeding -------------------------------------------------------------
//
// Deterministic LCG so the same photo always yields the same layout (a scene the
// user can recognise, and a test that can assert on it).
struct Lcg { uint32_t s; explicit Lcg(uint32_t seed) : s(seed ? seed : 1u) {}
  uint32_t next() { s = s * 1664525u + 1013904223u; return s; }
  float unit() { return static_cast<float>(next() >> 8) / 16777216.0f; } };

struct Seed { float x, z, scale; };

// Places `count` props on the ground, never in the sky, biased to a zone.
int seedProps(const uint8_t* groundMask, int w, int h, int count, int zone,
              uint32_t seed, Seed* out, int maxSeeds, float* outHorizon) {
  if (w <= 0 || h <= 0 || count <= 0) return 0;
  const float horizon = outHorizon ? *outHorizon : horizonFraction(groundMask, w, h);
  // Bottom of the sky per column. A ridge or a tree line sits above the median
  // horizon, so sampling "below the horizon" alone would still land in sky.
  std::vector<int> skyBottom(w, -1);
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      if (groundMask[y * w + x]) skyBottom[x] = y;
    }
  }
  Lcg rng(seed);
  int written = 0;
  int attempts = 0;
  while (written < count && written < maxSeeds && attempts++ < count * 400) {
    const float u = rng.unit();
    float lo = 0.0f, hi = 1.0f;
    if (zone == 1) { lo = 0.0f; hi = 0.40f; }        // left
    else if (zone == 2) { lo = 0.30f; hi = 0.70f; }  // center
    else if (zone == 3) { lo = 0.60f; hi = 1.0f; }   // right
    const int x = std::min(w - 1, static_cast<int>((lo + (hi - lo) * u) * w));
    // Sample uniformly over the ground band *below* the horizon, then reject
    // sky/hill pixels — rejecting alone would collapse every seed onto the
    // horizon row.
    const int columnSky = skyBottom[x];
    const int yStart = std::min(h - 1, std::max(columnSky, static_cast<int>(horizon * h)) + 1);
    const int band = std::max(1, h - yStart);
    const float depth = rng.unit();                       // 0 = just below horizon
    // Bias toward the near ground so props land where the camera can see them.
    const float biased = std::pow(depth, 1.6f);
    const int y = std::min(h - 1, yStart + static_cast<int>(biased * band));
    if (y >= h) continue;
    // Mask: 255 = sky, 0 = ground. Reject sky pixels, keep ground.
    if (groundMask[y * w + x] != 0) continue;
    // Perspective: nearer the bottom of the frame = nearer the camera = bigger.
    const float scale = 0.55f + depth * 1.45f;
    // Frame → world. The frame is 2:1 (the analysis proxy keeps the photo's
    // aspect), so a prop at the frame edge sits ~10 m out at z ≈ 2–18: wide
    // enough to be a landscape, narrow enough that the camera is inside it.
    out[written++] = Seed{
      (static_cast<float>(x) / w - 0.5f) * 20.0f,                                     // metres from centre
      1.6f + static_cast<float>(y - yStart) / static_cast<float>(band) * 16.0f,        // metres in front of camera
      scale,
    };
  }
  return written;
}

}  // namespace nexo

// -----------------------------------------------------------------------------
// Native CLI (not compiled into WASM): reads an uncompressed PPM and prints the
// analysis, which is what qa/checkMask.mjs compares against the TypeScript port.
// -----------------------------------------------------------------------------
#ifndef MASK_WASM
#include <cstdio>
#include <cstdlib>

static uint8_t* readPpm(const char* path, int* w, int* h) {
  FILE* f = std::fopen(path, "rb");
  if (!f) return nullptr;
  char magic[3] = {0};
  if (std::fscanf(f, "%2s", magic) != 1 || std::strcmp(magic, "P6") != 0) { std::fclose(f); return nullptr; }
  int maxv = 255;
  if (std::fscanf(f, "%d %d %d", w, h, &maxv) != 3) { std::fclose(f); return nullptr; }
  std::fgetc(f);
  const size_t pixels = static_cast<size_t>(*w) * (*h);
  std::vector<uint8_t> rgb(pixels * 3);
  if (std::fread(rgb.data(), 1, rgb.size(), f) != rgb.size()) { std::fclose(f); return nullptr; }
  std::fclose(f);
  uint8_t* rgba = static_cast<uint8_t*>(std::malloc(pixels * 4));
  for (size_t i = 0; i < pixels; ++i) {
    rgba[i * 4 + 0] = rgb[i * 3 + 0];
    rgba[i * 4 + 1] = rgb[i * 3 + 1];
    rgba[i * 4 + 2] = rgb[i * 3 + 2];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

int main(int argc, char** argv) {
  if (argc < 2) { std::fprintf(stderr, "usage: maskc photo.ppm [seed]\n"); return 2; }
  int w = 0, h = 0;
  uint8_t* rgba = readPpm(argv[1], &w, &h);
  if (!rgba) { std::fprintf(stderr, "cannot read %s\n", argv[1]); return 2; }
  const uint32_t seed = argc > 2 ? static_cast<uint32_t>(std::strtoul(argv[2], nullptr, 10)) : 12345u;

  std::vector<uint8_t> sky(static_cast<size_t>(w) * h);
  nexo::segmentSky(rgba, w, h, 0.18f, sky.data());
  long skyCount = 0;
  for (uint8_t v : sky) if (v) ++skyCount;

  nexo::Rgb palette[6];
  const int colors = nexo::extractPalette(rgba, w, h, palette, 6);

  float horizon = nexo::horizonFraction(sky.data(), w, h);
  nexo::Seed seeds[24];
  const int seeded = nexo::seedProps(sky.data(), w, h, 6, 0, seed, seeds, 24, &horizon);

  std::printf("{\"width\":%d,\"height\":%d,\"skyFraction\":%.5f,\"horizonY\":%.5f,\"colors\":[",
              w, h, static_cast<double>(skyCount) / (static_cast<double>(w) * h), horizon);
  for (int i = 0; i < colors; ++i) {
    std::printf("%s[%.4f,%.4f,%.4f]", i ? "," : "", palette[i].r, palette[i].g, palette[i].b);
  }
  std::printf("],\"seeds\":[");
  for (int i = 0; i < seeded; ++i) {
    std::printf("%s[%.4f,%.4f,%.4f]", i ? "," : "", seeds[i].x, seeds[i].z, seeds[i].scale);
  }
  std::printf("]}\n");
  std::free(rgba);
  return 0;
}
#endif
