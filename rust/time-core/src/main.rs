#![forbid(unsafe_code)]

use std::io::{self, BufRead, Write};
use time_core::{Segment, Wait, active_ms, union_ms};

const PROTOCOL: &str = "v1";

fn main() {
    let stdin = io::stdin();
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    for line in stdin.lock().lines() {
        let response = match line {
            Ok(line) => handle_request(&line),
            Err(_) => error_response("invalid UTF-8 request"),
        };
        let _ = writeln!(stdout, "{response}");
        let _ = stdout.flush();
    }
}

fn handle_request(line: &str) -> String {
    let mut fields = line.split('\t');
    if fields.next() != Some(PROTOCOL) {
        return error_response("unsupported protocol");
    }
    match fields.next() {
        Some("active-ms") => active_request(fields),
        Some("union-ms") => union_request(fields),
        Some(_) => error_response("unsupported command"),
        None => error_response("missing command"),
    }
}

fn active_request<'a>(mut fields: impl Iterator<Item = &'a str>) -> String {
    let (Some(start), Some(end), Some(count)) = (
        parse_i64(fields.next()),
        parse_i64(fields.next()),
        parse_usize(fields.next()),
    ) else {
        return error_response("invalid active-ms fields");
    };
    let mut waits = Vec::with_capacity(count);
    for _ in 0..count {
        let (Some(wait_start), Some(wait_end)) = (parse_i64(fields.next()), fields.next()) else {
            return error_response("invalid wait fields");
        };
        let end = if wait_end == "-" {
            None
        } else {
            match wait_end.parse().ok() {
                Some(value) => Some(value),
                None => return error_response("invalid wait end"),
            }
        };
        waits.push(Wait {
            start: wait_start,
            end,
        });
    }
    if fields.next().is_some() {
        return error_response("unexpected active-ms fields");
    }
    ok_response("active-ms", active_ms(start, end, &waits))
}

fn union_request<'a>(mut fields: impl Iterator<Item = &'a str>) -> String {
    let Some(count) = parse_usize(fields.next()) else {
        return error_response("invalid union-ms count");
    };
    let mut segments = Vec::with_capacity(count);
    for _ in 0..count {
        let (Some(start), Some(end)) = (parse_i64(fields.next()), parse_i64(fields.next())) else {
            return error_response("invalid segment fields");
        };
        segments.push(Segment { start, end });
    }
    if fields.next().is_some() {
        return error_response("unexpected union-ms fields");
    }
    ok_response("union-ms", union_ms(&segments))
}

fn parse_i64(value: Option<&str>) -> Option<i64> {
    value?.parse().ok()
}

fn parse_usize(value: Option<&str>) -> Option<usize> {
    value?.parse().ok()
}

fn ok_response(command: &str, value: i64) -> String {
    format!("{PROTOCOL}\tok\t{command}\t{value}")
}

fn error_response(message: &str) -> String {
    format!("{PROTOCOL}\terror\t{message}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_dispatches_a_union_request() {
        assert_eq!(
            handle_request("v1\tunion-ms\t2\t0\t10\t5\t12"),
            "v1\tok\tunion-ms\t12"
        );
    }
}
