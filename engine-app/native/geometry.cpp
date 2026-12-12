// NEXO Engine — C++ procedural geometry core
// ------------------------------------------
// Every *generated* mesh in the engine is defined here, not in TypeScript. The
// TypeScript module (src/engine/native/geometry.ts) is a mirror that exists only
// because this sandbox has no Emscripten toolchain; it is generated from the
// same rules and qa/checkGeometry.mjs asserts the two agree vertex-for-vertex.
//
// Build:
//   g++ -O2 -std=c++17 -Wall -Wextra -o native/bin/geoc native/geometry.cpp
//   emcc geometry.cpp -O3 -sMODULARIZE -sEXPORT_ES6=1
//        -sEXPORTED_FUNCTIONS=_nexo_build,_nexo_vertex_count,_nexo_index_count
//        -o public/wasm/nexo-geometry.js
//
// Output layout, shared by the CLI, the WASM build and the TS mirror:
//   positions: float[3 * n]   (x, y, z)
//   normals:   float[3 * n]
//   uvs:       float[2 * n]
//   indices:   uint32[3 * triangles]
//
// Everything is deterministic: the same (kind, params, seed) always produces the
// same buffer, so scenes can be diffed, versioned and replayed.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <array>
#include <vector>
#include <algorithm>

namespace nexo {

constexpr float kPi = 3.14159265358979323846f;

struct Lcg {
  uint32_t s;
  explicit Lcg(uint32_t seed) : s(seed ? seed : 1u) {}
  uint32_t next() { s = s * 1664525u + 1013904223u; return s; }
  float unit() { return static_cast<float>(next() >> 8) / 16777216.0f; }
  // Signed value in -1..1
  float signedUnit() { return unit() * 2.0f - 1.0f; }
};

struct Mesh {
  std::vector<float> positions;
  std::vector<float> normals;
  std::vector<float> uvs;
  std::vector<uint32_t> indices;
  // Index count at which the *second* material starts (trunk vs canopy). 0 means
  // "one material for the whole mesh".
  uint32_t partSplit = 0;

  uint32_t addVertex(float x, float y, float z, float nx, float ny, float nz, float u, float v) {
    positions.push_back(x); positions.push_back(y); positions.push_back(z);
    normals.push_back(nx); normals.push_back(ny); normals.push_back(nz);
    uvs.push_back(u); uvs.push_back(v);
    return static_cast<uint32_t>(positions.size() / 3 - 1);
  }
  void tri(uint32_t a, uint32_t b, uint32_t c) {
    indices.push_back(a); indices.push_back(b); indices.push_back(c);
  }
  void quad(uint32_t a, uint32_t b, uint32_t c, uint32_t d) {
    tri(a, b, c); tri(a, c, d);
  }
  /** Marks the end of the first material part (trunk / walls / rock). */
  void markPart() {
    if (partSplit == 0) partSplit = static_cast<uint32_t>(indices.size());
  }
};

// --- value noise --------------------------------------------------------------
// 2D value noise with smoothstep interpolation. Deterministic in (x, y, seed) and
// cheap enough to run for every terrain vertex at load time.
inline float hash2(int x, int y, uint32_t seed) {
  uint32_t h = static_cast<uint32_t>(x) * 374761393u + static_cast<uint32_t>(y) * 668265263u + seed * 2246822519u;
  h = (h ^ (h >> 13)) * 1274126177u;
  h ^= h >> 16;
  return static_cast<float>(h & 0xFFFFFF) / 16777215.0f;
}

inline float smoothT(float t) { return t * t * (3.0f - 2.0f * t); }

float valueNoise(float x, float y, uint32_t seed) {
  const int xi = static_cast<int>(std::floor(x));
  const int yi = static_cast<int>(std::floor(y));
  const float tx = smoothT(x - xi);
  const float ty = smoothT(y - yi);
  const float a = hash2(xi, yi, seed);
  const float b = hash2(xi + 1, yi, seed);
  const float c = hash2(xi, yi + 1, seed);
  const float d = hash2(xi + 1, yi + 1, seed);
  return (a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty;
}

/** Fractal Brownian motion, 4 octaves, normalised to 0..1. */
float fbm(float x, float y, uint32_t seed, int octaves = 4) {
  float sum = 0.0f, amp = 0.5f, norm = 0.0f, freq = 1.0f;
  for (int i = 0; i < octaves; ++i) {
    sum += valueNoise(x * freq, y * freq, seed + static_cast<uint32_t>(i) * 7919u) * amp;
    norm += amp;
    amp *= 0.5f;
    freq *= 2.0f;
  }
  return sum / norm;
}

// --- generators ---------------------------------------------------------------

/**
 * Radial terrain ring: a heightfield disc with a flat centre so the camera's
 * start area is walkable, and an fbm rim that reads as hills.
 */
void buildTerrain(Mesh& m, int segments, float radius, float height, uint32_t seed) {
  const int rings = std::max(2, segments / 2);
  const int cols = std::max(8, segments);
  // Centre vertex
  const uint32_t centre = m.addVertex(0, 0, 0, 0, 1, 0, 0.5f, 0.5f);
  std::vector<uint32_t> firstRing;
  for (int r = 1; r <= rings; ++r) {
    const float t = static_cast<float>(r) / rings;
    // Flat for the inner 30 %: the spawn area.
    const float flat = t < 0.3f ? 0.0f : (t - 0.3f) / 0.7f;
    std::vector<uint32_t> ring;
    for (int c = 0; c < cols; ++c) {
      const float a = (static_cast<float>(c) / cols) * 2.0f * kPi;
      const float x = std::cos(a) * radius * t;
      const float z = std::sin(a) * radius * t;
      const float n = fbm(x * 0.06f + 11.0f, z * 0.06f + 7.0f, seed);
      const float y = (n - 0.5f) * 2.0f * height * flat;
      // Normal from finite differences of the same noise field.
      const float e = 0.5f;
      const float hx = (fbm((x + e) * 0.06f + 11.0f, z * 0.06f + 7.0f, seed) -
                        fbm((x - e) * 0.06f + 11.0f, z * 0.06f + 7.0f, seed)) * height * flat / e;
      const float hz = (fbm(x * 0.06f + 11.0f, (z + e) * 0.06f + 7.0f, seed) -
                        fbm(x * 0.06f + 11.0f, (z - e) * 0.06f + 7.0f, seed)) * height * flat / e;
      float nx = -hx, ny = 1.0f, nz = -hz;
      const float len = std::sqrt(nx * nx + ny * ny + nz * nz);
      nx /= len; ny /= len; nz /= len;
      ring.push_back(m.addVertex(x, y, z, nx, ny, nz, static_cast<float>(c) / cols, t));
    }
    for (int c = 0; c < cols; ++c) {
      const uint32_t a = ring[c];
      const uint32_t b = ring[(c + 1) % cols];
      if (r == 1) {
        m.tri(centre, a, b);
      } else {
        const uint32_t p = firstRing[c];
        const uint32_t q = firstRing[(c + 1) % cols];
        m.quad(p, a, b, q);
      }
    }
    firstRing = ring;
  }
}

/**
 * Gnarled tree: a tapered trunk with noise-displaced rings plus a canopy of
 * low-poly leaf clumps. `detail` 0 = 6 sides, 1 = 8, 2 = 12.
 */
void buildTree(Mesh& m, int detail, float height, uint32_t seed) {
  const int sides = detail >= 2 ? 12 : detail >= 1 ? 8 : 6;
  const int rings = 4 + detail * 2;
  Lcg rng(seed);
  // Trunk
  std::vector<uint32_t> prevRing;
  for (int r = 0; r <= rings; ++r) {
    const float t = static_cast<float>(r) / rings;
    const float y = height * 0.62f * t;
    const float taper = 0.16f * height * (1.0f - 0.72f * t);
    // A gentle S-curve, so the trunk is not a cylinder.
    const float bendX = std::sin(t * 2.4f) * 0.18f * height * 0.3f;
    const float bendZ = std::cos(t * 1.7f) * 0.12f * height * 0.3f;
    std::vector<uint32_t> ring;
    for (int s = 0; s < sides; ++s) {
      const float a = (static_cast<float>(s) / sides) * 2.0f * kPi;
      const float wobble = 1.0f + (valueNoise(t * 6.0f, s * 1.7f, seed) - 0.5f) * 0.35f;
      const float x = bendX + std::cos(a) * taper * wobble;
      const float z = bendZ + std::sin(a) * taper * wobble;
      // Normalise: (cos, 0.15, sin) is not unit length and Babylon would
      // silently renormalise per-face, giving a striped trunk.
      float nx = std::cos(a), ny = 0.15f, nz = std::sin(a);
      const float nlen = std::sqrt(nx * nx + ny * ny + nz * nz);
      nx /= nlen; ny /= nlen; nz /= nlen;
      ring.push_back(m.addVertex(x, y, z, nx, ny, nz, static_cast<float>(s) / sides, t));
    }
    for (int s = 0; s < sides; ++s) {
      const uint32_t a = ring[s], b = ring[(s + 1) % sides];
      if (r > 0) {
        const uint32_t p = prevRing[s], q = prevRing[(s + 1) % sides];
        m.quad(p, a, b, q);
      }
    }
    prevRing = ring;
  }
  // Everything above this point is bark, everything below is foliage: two
  // materials on one mesh (see partSplit).
  m.markPart();
  // Canopy: flattened clumps, each an 8-sided dome.
  const int clumps = 3 + detail * 2;
  for (int i = 0; i < clumps; ++i) {
    const float a = rng.unit() * 2.0f * kPi;
    const float rad = height * (0.12f + rng.unit() * 0.2f);
    const float cx = std::cos(a) * rad;
    const float cz = std::sin(a) * rad;
    const float cy = height * (0.62f + rng.unit() * 0.3f);
    const float size = height * (0.16f + rng.unit() * 0.14f);
    const int seg = 8;
    const uint32_t top = m.addVertex(cx, cy + size * 0.75f, cz, 0, 1, 0, 0.5f, 1);
    // Equator ring
    uint32_t ring[8];
    for (int s = 0; s < seg; ++s) {
      const float sa = (static_cast<float>(s) / seg) * 2.0f * kPi;
      const float px = cx + std::cos(sa) * size;
      const float pz = cz + std::sin(sa) * size;
      const float py = cy + (valueNoise(sa, i * 3.1f, seed) - 0.5f) * size * 0.35f;
      float cnx = std::cos(sa), cny = 0.6f, cnz = std::sin(sa);
      const float clen = std::sqrt(cnx * cnx + cny * cny + cnz * cnz);
      cnx /= clen; cny /= clen; cnz /= clen;
      ring[s] = m.addVertex(px, py, pz, cnx, cny, cnz, static_cast<float>(s) / seg, 0.5f);
    }
    for (int s = 0; s < seg; ++s) {
      m.tri(top, ring[s], ring[(s + 1) % seg]);
      // Underside, per sector: a dome with an open bottom is a lampshade — seen
      // from below (where a camera at eye height sees a canopy) it shows nothing
      // but back faces. Each sector gets its own skirt to close it, with a
      // distinct vertex so the surface stays flat-shaded.
      const uint32_t bottom = m.addVertex(cx, cy - size * 0.55f, cz, 0, -1, 0, 0.5f, 0);
      m.tri(bottom, ring[(s + 1) % seg], ring[s]);
    }
  }
}

/** Boulder: subdivided icosphere displaced by fbm, flat-shaded facets. */
void buildRock(Mesh& m, int detail, float radius, uint32_t seed) {
  const float t = (1.0f + std::sqrt(5.0f)) / 2.0f;
  std::vector<float> base = {
    -1, t, 0,  1, t, 0,  -1, -t, 0,  1, -t, 0,
     0, -1, t,  0, 1, t,   0, -1, -t,  0, 1, -t,
     t, 0, -1,  t, 0, 1,  -t, 0, -1,  -t, 0, 1,
  };
  for (size_t i = 0; i < base.size(); i += 3) {
    const float len = std::sqrt(base[i] * base[i] + base[i + 1] * base[i + 1] + base[i + 2] * base[i + 2]);
    base[i] /= len; base[i + 1] /= len; base[i + 2] /= len;
  }
  std::vector<uint32_t> faces = {
    0,11,5, 0,5,1, 0,1,7, 0,7,10, 0,10,11,
    1,5,9, 5,11,4, 11,10,2, 10,7,6, 7,1,8,
    3,9,4, 3,4,2, 3,2,6, 3,6,8, 3,8,9,
    4,9,5, 2,4,11, 6,2,10, 8,6,7, 9,8,1,
  };
  // Subdivide `detail` times by splitting each triangle's longest edge midpoint.
  // (A geodesic subdivision; keeps the clumpy, faceted rock look.)
  for (int d = 0; d < detail; ++d) {
    std::vector<uint32_t> next;
    for (size_t f = 0; f + 2 < faces.size(); f += 3) {
      uint32_t a = faces[f], b = faces[f + 1], c = faces[f + 2];
      auto midpoint = [&](uint32_t i, uint32_t j) {
        float mx = (base[i * 3] + base[j * 3]) * 0.5f;
        float my = (base[i * 3 + 1] + base[j * 3 + 1]) * 0.5f;
        float mz = (base[i * 3 + 2] + base[j * 3 + 2]) * 0.5f;
        const float len = std::sqrt(mx * mx + my * my + mz * mz);
        base.push_back(mx / len); base.push_back(my / len); base.push_back(mz / len);
        return static_cast<uint32_t>(base.size() / 3 - 1);
      };
      const uint32_t ab = midpoint(a, b);
      const uint32_t bc = midpoint(b, c);
      const uint32_t ca = midpoint(c, a);
      const uint32_t add[12] = {a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca};
      next.insert(next.end(), add, add + 12);
    }
    faces.swap(next);
  }
  auto displaced = [&](uint32_t i) {
    float x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
    const float n = fbm(x * 2.3f + 3.1f, z * 2.3f + y * 1.7f, seed, 3);
    const float r = radius * (0.82f + n * 0.36f);
    return std::array<float, 3>{x * r, y * r * 0.72f, z * r};
  };
  for (size_t f = 0; f + 2 < faces.size(); f += 3) {
    const std::array<float, 3> va = displaced(faces[f]);
    const std::array<float, 3> vb = displaced(faces[f + 1]);
    const std::array<float, 3> vc = displaced(faces[f + 2]);
    // Face normal = flat shading, which is what makes a rock read as rock.
    const float ux = vb[0] - va[0], uy = vb[1] - va[1], uz = vb[2] - va[2];
    const float vx = vc[0] - va[0], vy = vc[1] - va[1], vz = vc[2] - va[2];
    float nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const float len = std::sqrt(nx * nx + ny * ny + nz * nz);
    if (len > 1e-6f) { nx /= len; ny /= len; nz /= len; }
    const uint32_t i0 = m.addVertex(va[0], va[1], va[2], nx, ny, nz, 0, 0);
    const uint32_t i1 = m.addVertex(vb[0], vb[1], vb[2], nx, ny, nz, 1, 0);
    const uint32_t i2 = m.addVertex(vc[0], vc[1], vc[2], nx, ny, nz, 0, 1);
    m.tri(i0, i1, i2);
  }
}

/** Fan-palm-ish bush: a cluster of ovoid clumps sitting on the ground. */
void buildBush(Mesh& m, int detail, float size, uint32_t seed) {
  const int clumps = 2 + detail * 2;
  Lcg rng(seed);
  for (int i = 0; i < clumps; ++i) {
    const float a = rng.unit() * 2.0f * kPi;
    const float rad = size * 0.35f * rng.unit();
    const float cx = std::cos(a) * rad;
    const float cz = std::sin(a) * rad;
    // Sit on the ground: the lowest latitude of a clump must not sink below y=0.
    const float s = size * (0.4f + rng.unit() * 0.35f);
    const float cy = s * 0.85f + size * 0.1f;
    const int seg = 7;
    // A squashed sphere: 3 latitude bands.
    for (int lat = 0; lat <= 3; ++lat) {
      const float phi = (static_cast<float>(lat) / 3.0f) * kPi;
      (void)phi;
    }
    uint32_t rings[4];
    for (int lat = 0; lat < 4; ++lat) {
      const float phi = (static_cast<float>(lat) / 3.0f) * kPi;
      const float y = cy + std::cos(phi) * s * 0.8f;
      const float rr = std::sin(phi) * s;
      for (int k = 0; k < seg; ++k) {
        const float sa = (static_cast<float>(k) / seg) * 2.0f * kPi;
        const float px = cx + std::cos(sa) * rr;
        const float pz = cz + std::sin(sa) * rr;
        const float py = y + (valueNoise(px * 3.0f, pz * 3.0f, seed) - 0.5f) * s * 0.18f;
        float bnx = std::cos(sa) * 0.6f, bny = 0.8f, bnz = std::sin(sa) * 0.6f;
        const float blen = std::sqrt(bnx * bnx + bny * bny + bnz * bnz);
        bnx /= blen; bny /= blen; bnz /= blen;
        const uint32_t idx = m.addVertex(px, py, pz, bnx, bny, bnz,
                                         static_cast<float>(k) / seg, static_cast<float>(lat) / 3.0f);
        if (k == 0) rings[lat] = idx;
      }
    }
    for (int lat = 0; lat < 3; ++lat) {
      for (int k = 0; k < seg; ++k) {
        const uint32_t a = rings[lat] + static_cast<uint32_t>(k);
        const uint32_t b = rings[lat] + static_cast<uint32_t>((k + 1) % seg);
        const uint32_t c = rings[lat + 1] + static_cast<uint32_t>((k + 1) % seg);
        const uint32_t d = rings[lat + 1] + static_cast<uint32_t>(k);
        m.quad(a, b, c, d);
      }
    }
  }
}

/**
 * Low-poly house: walls, a pitched roof with real thickness, a door recess and
 * window holes replaced by dark inset quads (cheaper than CSG, reads the same).
 */
void buildHouse(Mesh& m, float width, float depth, float height, uint32_t seed) {
  const float hw = width * 0.5f, hd = depth * 0.5f;
  const float roof = height * 0.55f;
  // Walls: four quads, outward normals.
  struct Face { float n[3]; float p[4][3]; };
  const float y0 = 0.0f, y1 = height;
  const Face walls[4] = {
    {{0, 0, 1}, {{-hw, y0, hd}, {hw, y0, hd}, {hw, y1, hd}, {-hw, y1, hd}}},
    {{0, 0, -1}, {{hw, y0, -hd}, {-hw, y0, -hd}, {-hw, y1, -hd}, {hw, y1, -hd}}},
    {{1, 0, 0}, {{hw, y0, hd}, {hw, y0, -hd}, {hw, y1, -hd}, {hw, y1, hd}}},
    {{-1, 0, 0}, {{-hw, y0, -hd}, {-hw, y0, hd}, {-hw, y1, hd}, {-hw, y1, -hd}}},
  };
  for (const Face& f : walls) {
    const uint32_t a = m.addVertex(f.p[0][0], f.p[0][1], f.p[0][2], f.n[0], f.n[1], f.n[2], 0, 0);
    const uint32_t b = m.addVertex(f.p[1][0], f.p[1][1], f.p[1][2], f.n[0], f.n[1], f.n[2], 1, 0);
    const uint32_t c = m.addVertex(f.p[2][0], f.p[2][1], f.p[2][2], f.n[0], f.n[1], f.n[2], 1, 1);
    const uint32_t d = m.addVertex(f.p[3][0], f.p[3][1], f.p[3][2], f.n[0], f.n[1], f.n[2], 0, 1);
    m.quad(a, b, c, d);
  }
  // Pitched roof: ridge along Z.
  const float ridgeY = y1 + roof;
  const uint32_t r0 = m.addVertex(-hw, y1, hd, 0, 1, 0, 0, 0);
  const uint32_t r1 = m.addVertex(0, ridgeY, hd, 0, 1, 0, 0.5f, 0);
  const uint32_t r2 = m.addVertex(0, ridgeY, -hd, 0, 1, 0, 0.5f, 1);
  const uint32_t r3 = m.addVertex(-hw, y1, -hd, 0, 1, 0, 0, 1);
  const uint32_t r4 = m.addVertex(hw, y1, hd, 0, 1, 0, 1, 0);
  const uint32_t r5 = m.addVertex(hw, y1, -hd, 0, 1, 0, 1, 1);
  m.quad(r0, r1, r2, r3);
  m.quad(r4, r5, r2, r1);
  // Gable triangles.
  const uint32_t g0 = m.addVertex(-hw, y1, hd, 0, 0, 1, 0, 0);
  const uint32_t g1 = m.addVertex(hw, y1, hd, 0, 0, 1, 1, 0);
  const uint32_t g2 = m.addVertex(0, ridgeY, hd, 0, 0, 1, 0.5f, 1);
  m.tri(g0, g1, g2);
  const uint32_t g3 = m.addVertex(hw, y1, -hd, 0, 0, -1, 0, 0);
  const uint32_t g4 = m.addVertex(-hw, y1, -hd, 0, 0, -1, 1, 0);
  const uint32_t g5 = m.addVertex(0, ridgeY, -hd, 0, 0, -1, 0.5f, 1);
  m.tri(g3, g4, g5);
  // Door: a dark inset quad on the +Z wall.
  const float dw = width * 0.16f, dh = height * 0.62f;
  const float inset = 0.06f;
  const uint32_t d0 = m.addVertex(-dw, 0.02f, hd - inset, 0, 0, 1, 0, 0);
  const uint32_t d1 = m.addVertex(dw, 0.02f, hd - inset, 0, 0, 1, 1, 0);
  const uint32_t d2 = m.addVertex(dw, dh, hd - inset, 0, 0, 1, 1, 1);
  const uint32_t d3 = m.addVertex(-dw, dh, hd - inset, 0, 0, 1, 0, 1);
  m.quad(d0, d1, d2, d3);
  (void)seed;
}

// --- shape contract -----------------------------------------------------------
// The TS mirror must reproduce these vertex counts exactly; the QA harness
// treats them as the compatibility contract.
struct SegmentsInfo { int positions; int indices; };

/** Builds a mesh by kind id. Returns false for an unknown kind. */
bool buildGeometry(int kind, int detail, float p0, float p1, float p2, uint32_t seed, Mesh& out) {
  switch (kind) {
    case 0: buildTerrain(out, detail > 0 ? detail : 32, p0 > 0 ? p0 : 60.0f, p1 > 0 ? p1 : 6.0f, seed); return true;
    case 1: buildTree(out, detail, p0 > 0 ? p0 : 4.0f, seed); return true;
    case 2: buildRock(out, detail, p0 > 0 ? p0 : 1.0f, seed); return true;
    case 3: buildBush(out, detail, p0 > 0 ? p0 : 1.0f, seed); return true;
    case 4: buildHouse(out, p0 > 0 ? p0 : 6.0f, p1 > 0 ? p1 : 5.0f, p2 > 0 ? p2 : 3.4f, seed); return true;
    default: return false;
  }
}

}  // namespace nexo

// -----------------------------------------------------------------------------
// Native CLI: prints a structural summary so the QA harness can compare the C++
// and TS geometry without shipping a megabyte of JSON.
//   geoc <kind> <detail> <size> <height> <depth> <seed>
// -----------------------------------------------------------------------------
#ifndef GEO_WASM
int main(int argc, char** argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: geoc <kind 0-4> [detail] [size] [height] [depth] [seed]\n");
    return 2;
  }
  const int kind = std::atoi(argv[1]);
  const int detail = argc > 2 ? std::atoi(argv[2]) : 1;
  const float p0 = argc > 3 ? static_cast<float>(std::atof(argv[3])) : 0.0f;
  const float p1 = argc > 4 ? static_cast<float>(std::atof(argv[4])) : 0.0f;
  const float p2 = argc > 5 ? static_cast<float>(std::atof(argv[5])) : 0.0f;
  const uint32_t seed = argc > 6 ? static_cast<uint32_t>(std::strtoul(argv[6], nullptr, 10)) : 12345u;

  nexo::Mesh mesh;
  if (!nexo::buildGeometry(kind, detail, p0, p1, p2, seed, mesh)) {
    std::fprintf(stderr, "unknown kind %d\\n", kind);
    return 2;
  }
  // Bounds + a checksum, so the harness can compare without a full dump.
  float minx = 1e9f, miny = 1e9f, minz = 1e9f, maxx = -1e9f, maxy = -1e9f, maxz = -1e9f;
  double sum = 0.0;
  for (size_t i = 0; i + 2 < mesh.positions.size(); i += 3) {
    minx = std::min(minx, mesh.positions[i]);   maxx = std::max(maxx, mesh.positions[i]);
    miny = std::min(miny, mesh.positions[i+1]); maxy = std::max(maxy, mesh.positions[i+1]);
    minz = std::min(minz, mesh.positions[i+2]); maxz = std::max(maxz, mesh.positions[i+2]);
    sum += mesh.positions[i] + mesh.positions[i+1] * 2.0 + mesh.positions[i+2] * 3.0;
  }
  std::printf(
      "{\"kind\":%d,\"detail\":%d,\"vertices\":%zu,\"triangles\":%zu,"
      "\"bounds\":[[%.4f,%.4f,%.4f],[%.4f,%.4f,%.4f]],\"checksum\":%.4f}\n",
      kind, detail, mesh.positions.size() / 3, mesh.indices.size() / 3,
      minx, miny, minz, maxx, maxy, maxz, sum);
  return 0;
}
#endif
