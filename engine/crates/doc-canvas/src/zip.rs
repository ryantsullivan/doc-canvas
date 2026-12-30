//! Writing and reading zip files, which is what a Word document is.

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::{Compression, Crc};
use std::io::{self, Read, Write};

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
/// Version 2.0, which has folders and deflate.
const VERSION: u16 = 20;
/// Names are in UTF-8.
const FLAGS: u16 = 1 << 11;
const DEFLATED: u16 = 8;
/// The first of January 1980, the start of time here.
const DATE: u16 = (1 << 5) | 1;

/// The files, by their paths, as one. Fails when something is larger than 4 GB.
pub fn zip<'a>(files: impl IntoIterator<Item = (&'a str, &'a [u8])>) -> io::Result<Vec<u8>> {
    let too_large = |_| io::Error::other("The file is too large.");
    let long = |length: usize| u32::try_from(length).map_err(too_large);
    let short = |length: usize| u16::try_from(length).map_err(too_large);
    let mut all = Vec::new();
    let mut central = Vec::new();
    let mut count = 0;
    for (path, data) in files {
        let mut packed = DeflateEncoder::new(Vec::new(), Compression::default());
        packed.write_all(data)?;
        let packed = packed.finish()?;
        let mut crc = Crc::new();
        crc.update(data);
        let start = long(all.len())?;

        // The same in both places: from the version to the length of the extra field.
        let mut about = Vec::new();
        for part in [VERSION, FLAGS, DEFLATED, 0, DATE] {
            about.extend(part.to_le_bytes());
        }
        for part in [crc.sum(), long(packed.len())?, long(data.len())?] {
            about.extend(part.to_le_bytes());
        }
        for part in [short(path.len())?, 0] {
            about.extend(part.to_le_bytes());
        }

        all.extend(LOCAL.to_le_bytes());
        all.extend(&about);
        all.extend(path.as_bytes());
        all.extend(packed);

        central.extend(CENTRAL.to_le_bytes());
        central.extend(VERSION.to_le_bytes());
        central.extend(about);
        // No comment, the first disk, no attributes.
        central.extend([0; 10]);
        central.extend(start.to_le_bytes());
        central.extend(path.as_bytes());
        count += 1;
    }
    let start = long(all.len())?;
    let length = long(central.len())?;
    all.extend(central);
    all.extend(END.to_le_bytes());
    all.extend([0; 4]);
    for _ in 0..2 {
        all.extend(short(count)?.to_le_bytes());
    }
    all.extend(length.to_le_bytes());
    all.extend(start.to_le_bytes());
    all.extend([0; 2]);
    Ok(all)
}

/// The files in a zip file that `wanted` picks, by their paths. `None` when it is no zip file, or when what
/// is in it would take more than `most` bytes.
pub fn unzip(
    all: &[u8],
    wanted: impl Fn(&str) -> bool,
    most: usize,
) -> Option<Vec<(String, Vec<u8>)>> {
    let short =
        |at: usize| Some(usize::from(u16::from_le_bytes(all.get(at..at + 2)?.try_into().ok()?)));
    let long =
        |at: usize| usize::try_from(u32::from_le_bytes(all.get(at..at + 4)?.try_into().ok()?)).ok();
    // The end record has a comment of up to 64 KB after it.
    let first = all.len().saturating_sub(22 + 0xffff);
    let end = (first..=all.len().checked_sub(22)?)
        .rev()
        .find(|at| all[*at..].starts_with(&END.to_le_bytes()))?;
    let (count, mut at) = (short(end + 10)?, long(end + 16)?);
    let mut left = most;
    let mut files = Vec::new();
    for _ in 0..count {
        if !all.get(at..)?.starts_with(&CENTRAL.to_le_bytes()) {
            return None;
        }
        let (method, packed, start) = (short(at + 10)?, long(at + 20)?, long(at + 42)?);
        let name = at + 46..at + 46 + short(at + 28)?;
        let next = name.end + short(at + 30)? + short(at + 32)?;
        let name = String::from_utf8_lossy(all.get(name)?).into_owned();
        at = next;
        if !wanted(&name) {
            continue;
        }
        let data = start.checked_add(30)? + short(start + 26)? + short(start + 28)?;
        let packed = all.get(data..data.checked_add(packed)?)?;
        let mut data = Vec::new();
        let limit = left as u64 + 1;
        match method {
            0 => packed.take(limit).read_to_end(&mut data).ok()?,
            8 => DeflateDecoder::new(packed).take(limit).read_to_end(&mut data).ok()?,
            _ => return None,
        };
        left = left.checked_sub(data.len())?;
        files.push((name, data));
    }
    Some(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_packed_comes_out_again() {
        let long = "word ".repeat(5000);
        let files = [("a.xml", long.as_bytes()), ("b/c.xml", b"<c/>"), ("d.png", b"x")];
        let packed = zip(files).unwrap();
        let is_xml = |name: &str| name.ends_with(".xml");
        let out = unzip(&packed, is_xml, 100_000).unwrap();
        assert_eq!(
            out,
            [("a.xml".into(), long.clone().into_bytes()), ("b/c.xml".into(), b"<c/>".to_vec())]
        );
        assert!(unzip(&packed, is_xml, 1000).is_none());
        assert!(unzip(b"no zip file at all, only some text", is_xml, 1000).is_none());
        for end in 0..packed.len() {
            unzip(&packed[..end], is_xml, 100_000);
        }
    }
}
