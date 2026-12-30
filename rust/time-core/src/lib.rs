#![forbid(unsafe_code)]

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wait {
    pub start: i64,
    pub end: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Segment {
    pub start: i64,
    pub end: i64,
}

pub fn active_ms(start: i64, end: i64, waits: &[Wait]) -> i64 {
    let mut sorted = waits.to_vec();
    sorted.sort_by_key(|wait| wait.start);
    let mut cursor = start;
    let mut active = 0_i64;
    for wait in sorted {
        if wait.start >= end {
            break;
        }
        active = active.saturating_add(wait.start.saturating_sub(cursor).max(0));
        let wait_end = wait.end.unwrap_or(end);
        cursor = cursor.max(end.min(wait_end));
    }
    active.saturating_add(end.saturating_sub(cursor).max(0))
}

pub fn union_ms(segments: &[Segment]) -> i64 {
    let mut sorted = segments.to_vec();
    sorted.sort_by_key(|segment| segment.start);
    let mut cursor: Option<i64> = None;
    let mut total = 0_i64;
    for segment in sorted {
        let start = cursor.map_or(segment.start, |stop| segment.start.max(stop));
        total = total.saturating_add(segment.end.saturating_sub(start).max(0));
        cursor = Some(cursor.map_or(segment.end, |stop| stop.max(segment.end)));
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excludes_overlapping_question_waits() {
        assert_eq!(
            active_ms(
                1_000,
                8_000,
                &[
                    Wait {
                        start: 2_000,
                        end: Some(6_000),
                    },
                    Wait {
                        start: 5_000,
                        end: Some(7_000),
                    },
                ],
            ),
            2_000
        );
    }

    #[test]
    fn open_wait_stops_at_the_interval_end() {
        assert_eq!(
            active_ms(
                1_000,
                4_000,
                &[Wait {
                    start: 2_000,
                    end: None,
                }],
            ),
            1_000
        );
    }

    #[test]
    fn unions_overlapping_and_disjoint_segments() {
        assert_eq!(
            union_ms(&[
                Segment {
                    start: 5_000,
                    end: 9_000,
                },
                Segment {
                    start: 1_000,
                    end: 6_000,
                },
                Segment {
                    start: 12_000,
                    end: 13_000,
                },
            ]),
            9_000
        );
    }
}
