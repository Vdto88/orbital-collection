//! Palette-space hue shift — the "rgb space shift" transform for orbital
//! collections whose container art is an indexed-color PNG (PNG8).
//!
//! Instead of decoding and re-encoding the whole image per call (O(pixels),
//! fuel-heavy, and hard to mirror bit-exactly in a browser preview), the
//! transform rewrites ONLY the `PLTE` chunk: each palette entry is hue-rotated
//! by `index * 360 / steps` degrees, and the chunk CRC is recomputed. Pixel
//! data (IDAT) is byte-identical to the container's, so:
//!
//! - cost is O(palette) — at most 256 entries, trivial fuel at any image size;
//! - `index % steps == 0` is a perfect identity (byte-identical output);
//! - a JS preview can reproduce the exact same bytes with the same f64 math
//!   (IEEE 754 doubles behave identically in wasm and JS given the same
//!   operation order).
//!
//! Non-PNG or non-indexed input falls through unchanged (identity), so a
//! collection wired with this transform never bricks `get_data`.

use crate::BytesTransform;

const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/// CRC-32 (ISO 3309, polynomial 0xEDB88320) over `parts` concatenated —
/// exactly what PNG chunk CRCs use (type bytes + data bytes).
fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c: u32 = 0xffff_ffff;
    for part in parts {
        for &b in *part {
            c ^= b as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            }
        }
    }
    !c
}

/// Hue-rotate one sRGB entry by `deg` degrees (HSV round trip in f64).
///
/// The operation order here is load-bearing: the browser preview mirrors it
/// statement-for-statement so palette bytes match bit-exactly.
fn hue_shift_rgb(r: u8, g: u8, b: u8, deg: f64) -> (u8, u8, u8) {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;

    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let d = max - min;
    if d == 0.0 {
        // grays have no hue — identity keeps the shift index-independent
        return (r, g, b);
    }

    let v = max;
    let s = d / max;

    let mut h = if rf >= gf && rf >= bf {
        60.0 * ((gf - bf) / d)
    } else if gf >= bf {
        60.0 * ((bf - rf) / d + 2.0)
    } else {
        60.0 * ((rf - gf) / d + 4.0)
    };

    h = (h + deg) % 360.0;
    if h < 0.0 {
        h += 360.0;
    }

    let c = v * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = v - c;

    let sector = (h / 60.0) as u32; // 0..=5
    let (r1, g1, b1) = match sector {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };

    (
        ((r1 + m) * 255.0).round() as u8,
        ((g1 + m) * 255.0).round() as u8,
        ((b1 + m) * 255.0).round() as u8,
    )
}

/// Rewrite the PLTE chunk of `png` with every entry hue-rotated by
/// `index * 360 / steps` degrees. Returns `None` (caller falls back to
/// identity) when the input is not a PNG or has no palette.
pub fn shift_palette(png: &[u8], index: u128, steps: u32) -> Option<Vec<u8>> {
    if steps == 0 || png.len() < 8 || png[0..8] != PNG_SIGNATURE {
        return None;
    }
    let deg = (index % steps as u128) as f64 * 360.0 / steps as f64;

    let mut out = Vec::with_capacity(png.len());
    out.extend_from_slice(&png[0..8]);

    let mut pos = 8usize;
    let mut found_plte = false;
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes(png[pos..pos + 4].try_into().ok()?) as usize;
        let chunk_end = pos + 12 + len;
        if chunk_end > png.len() {
            return None; // malformed
        }
        let ctype = &png[pos + 4..pos + 8];
        let data = &png[pos + 8..pos + 8 + len];

        if ctype == b"PLTE" && len % 3 == 0 {
            found_plte = true;
            let mut shifted = Vec::with_capacity(len);
            for entry in data.chunks_exact(3) {
                let (r, g, b) = hue_shift_rgb(entry[0], entry[1], entry[2], deg);
                shifted.extend_from_slice(&[r, g, b]);
            }
            out.extend_from_slice(&png[pos..pos + 4]); // length
            out.extend_from_slice(ctype);
            out.extend_from_slice(&shifted);
            out.extend_from_slice(&crc32(&[ctype, &shifted]).to_be_bytes());
        } else {
            out.extend_from_slice(&png[pos..chunk_end]);
        }
        pos = chunk_end;
    }

    if !found_plte {
        return None;
    }
    Some(out)
}

/// The transform: hue-rotate the palette by `index * 360 / steps`.
pub struct PaletteHueShiftTransform {
    /// Collection size — index N of N steps completes the full hue circle.
    pub steps: u32,
}

impl BytesTransform for PaletteHueShiftTransform {
    fn transform(&self, input: &[u8], index: u128, _sequence: u128) -> Vec<u8> {
        match shift_palette(input, index, self.steps) {
            Some(v) => v,
            None => input.to_vec(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Minimal 1-entry-palette PNG assembled by hand: sig + IHDR + PLTE + end.
    fn tiny_png(r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut v = PNG_SIGNATURE.to_vec();
        for (ctype, data) in [
            (&b"IHDR"[..], vec![0, 0, 0, 1, 0, 0, 0, 1, 8, 3, 0, 0, 0]),
            (&b"PLTE"[..], vec![r, g, b]),
            (&b"IEND"[..], vec![]),
        ] {
            v.extend_from_slice(&(data.len() as u32).to_be_bytes());
            v.extend_from_slice(ctype);
            v.extend_from_slice(&data);
            v.extend_from_slice(&crc32(&[ctype, &data]).to_be_bytes());
        }
        v
    }

    #[test]
    fn index_zero_is_byte_identity() {
        let png = tiny_png(200, 50, 25);
        assert_eq!(shift_palette(&png, 0, 243).unwrap(), png);
        assert_eq!(shift_palette(&png, 243, 243).unwrap(), png); // wraps
    }

    #[test]
    fn shift_changes_palette_but_preserves_structure() {
        let png = tiny_png(200, 50, 25);
        let out = shift_palette(&png, 121, 243).unwrap();
        assert_eq!(out.len(), png.len());
        assert_ne!(out, png);
        // signature + IHDR untouched
        assert_eq!(&out[..33], &png[..33]);
    }

    #[test]
    fn gray_pixels_never_shift() {
        let png = tiny_png(128, 128, 128);
        assert_eq!(shift_palette(&png, 100, 243).unwrap(), png);
    }

    #[test]
    fn non_png_falls_through() {
        assert!(shift_palette(b"not a png", 1, 243).is_none());
    }

    #[test]
    fn crc_matches_png_spec_vector() {
        // CRC32 of "IEND" (empty data) is the well-known 0xAE426082.
        assert_eq!(crc32(&[b"IEND", &[]]), 0xae42_6082);
    }
}
