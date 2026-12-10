pub(crate) fn decode(luma: &[u8], width: usize, height: usize) -> Option<String> {
    if width == 0 || height == 0 || luma.len() < width * height {
        return None;
    }
    let mut image = rqrr::PreparedImage::prepare_from_greyscale(width, height, |x, y| luma[y * width + x]);
    image.detect_grids().into_iter().find_map(|grid| grid.decode().ok().map(|(_, text)| text))
}

#[cfg(test)]
mod tests {
    use super::decode;

    fn render(text: &str, scale: usize) -> (Vec<u8>, usize) {
        let code = qrcode::QrCode::new(text.as_bytes()).unwrap();
        let modules = code.width();
        let quiet = 4;
        let side = (modules + quiet * 2) * scale;
        let colors = code.to_colors();
        let mut luma = vec![255u8; side * side];
        for y in 0..side {
            for x in 0..side {
                let (mx, my) = ((x / scale).wrapping_sub(quiet), (y / scale).wrapping_sub(quiet));
                if mx < modules && my < modules && colors[my * modules + mx] == qrcode::Color::Dark {
                    luma[y * side + x] = 0;
                }
            }
        }
        (luma, side)
    }

    #[test]
    fn reads_a_pairing_link() {
        let link = "https://mac.tailnet.ts.net/#pair=abcdefghijklmnop";
        let (luma, side) = render(link, 6);
        assert_eq!(decode(&luma, side, side).as_deref(), Some(link));
    }

    #[test]
    fn a_blank_or_short_frame_reads_nothing() {
        assert_eq!(decode(&[255; 64 * 64], 64, 64), None);
        assert_eq!(decode(&[0; 10], 64, 64), None);
    }
}
