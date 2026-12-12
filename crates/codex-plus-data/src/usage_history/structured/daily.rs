//! 单个本机会话的五日用量。只返回按日和模型分组的数字，不创建持久索引。
use super::*;
use index_budget::{Budget, Usage};

#[derive(Default)]
struct DailyCache {
    home: PathBuf,
    listed: Option<Instant>,
    paths: HashMap<String, Vec<PathBuf>>,
    sessions: HashMap<String, (Instant, Index)>,
}

/// 同一轮回填共用一次目录枚举。文件名只筛选候选，归属还要核对日志头。
impl DailyCache {
    fn read(&mut self, home: PathBuf, id: &str, today: NaiveDate) -> io::Result<Value> {
        if self.home != home {
            *self = Self {
                home,
                ..Self::default()
            };
        }
        if self
            .listed
            .is_none_or(|at| at.elapsed() > Duration::from_secs(20))
        {
            let mut errors = 0;
            let mut paths = HashMap::<String, Vec<PathBuf>>::new();
            for path in discover(&self.home, false, &mut errors) {
                let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                    continue;
                };
                let stem = name.trim_end_matches(".zst").trim_end_matches(".jsonl");
                let first = stem.split('_').next().unwrap_or(stem);
                let Some(owner) = first
                    .get(first.len().saturating_sub(36)..)
                    .and_then(super::super::normalize_session_id)
                else {
                    continue;
                };
                paths.entry(owner).or_default().push(path);
            }
            if errors != 0 {
                return Err(io::Error::other("会话目录未完整读取"));
            }
            self.paths = paths;
            self.listed = Some(Instant::now());
        }
        let Some(paths) = self.paths.get(id) else {
            return Ok(json!({"status":"unavailable","dailyVersion":1}));
        };
        self.sessions
            .retain(|_, (at, _)| at.elapsed() < Duration::from_secs(900));
        let mut index = self
            .sessions
            .remove(id)
            .map(|(_, index)| index)
            .unwrap_or_default();
        let cutoff = today - Days::days(4);
        index.files.retain(|path, _| paths.contains(path));
        let mut budget = Budget::new(index.files.values());
        budget.activity_limit = 0;
        let mut pending = false;
        let mut bytes = 0;
        for path in paths {
            let state = index.files.entry(path.clone()).or_default();
            state.bytes_read = 0;
            budget.replace(Usage::of(state), Usage::default());
            let complete = state.read_with_budget(path, cutoff, &mut budget)?;
            bytes += state.bytes_read;
            budget.replace(Usage::default(), Usage::of(state));
            if !complete {
                pending = true;
                break;
            }
            if state.identity_conflict || state.session != id || state.invalid_counts {
                return Err(io::Error::other("会话标识或用量记录不完整"));
            }
        }
        let result = if pending {
            json!({"status":"pending","dailyVersion":1,"bytesRead":bytes})
        } else {
            summarize(&mut index, id, cutoff, today, bytes)
        };
        self.sessions.insert(id.to_owned(), (Instant::now(), index));
        // 只缓存计量游标和近五日事件。空闲会话可从文件重建。
        while self.sessions.len() > 64
            || self
                .sessions
                .values()
                .flat_map(|(_, index)| index.files.values())
                .map(|s| s.retained_charge)
                .sum::<usize>()
                > 64 * 1024 * 1024
        {
            let Some(oldest) = self
                .sessions
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            self.sessions.remove(&oldest);
        }
        Ok(result)
    }
}

fn summarize(
    index: &mut Index,
    id: &str,
    cutoff: NaiveDate,
    today: NaiveDate,
    bytes: u64,
) -> Value {
    index.collision_families = index.observed_collisions().into_keys().collect();
    index.apply_collision_ids();
    let mut snapshot = Snapshot::default();
    index.select_observations(cutoff, &mut snapshot, &mut BTreeMap::new());
    index.resolve_counts(&mut snapshot);
    // 有明确响应 ID 的逐次回执可能比累计事件早到，也可能在压缩时没有对应增量。
    // 同一轮里逐次回执能逐笔覆盖所有增量时，以回执为准，否则沿用原生累计链。
    let mut receipts = BTreeMap::new();
    let mut conflicts = HashSet::new();
    for event in index
        .files
        .values()
        .flat_map(|s| &s.events)
        .filter(|e| e.session == id && !e.inherited && e.terminal_response.is_some())
    {
        if let Some(prior) = receipts.insert(event.original_id, event)
            && (event.delta != prior.delta || event.turn != prior.turn || event.date != prior.date)
        {
            conflicts.insert(event.turn.as_str());
            conflicts.insert(prior.turn.as_str());
        }
    }
    let contradictory = !conflicts.is_empty();
    let key = |e: &UsageEvent| (e.turn.clone(), e.delta.input_tokens, e.delta.output_tokens);
    let mut available = HashMap::new();
    for e in receipts.values() {
        *available.entry(key(e)).or_insert(0usize) += 1;
    }
    let counters = snapshot
        .events
        .iter()
        .filter(|e| e.session == id && !e.inherited && e.delta.total_tokens > 0);
    for e in counters.clone() {
        let count = available.entry(key(e)).or_default();
        if *count == 0 {
            conflicts.insert(e.turn.as_str());
        } else {
            *count -= 1;
        }
    }
    let mut groups = BTreeMap::new();
    let mut complete =
        !contradictory && snapshot.issues == 0 && index.files.values().all(|s| s.issues == 0);
    for e in counters
        .filter(|e| conflicts.contains(e.turn.as_str()))
        .chain(
            receipts
                .into_values()
                .filter(|e| !conflicts.contains(e.turn.as_str())),
        )
    {
        if e.date > today || e.date < cutoff {
            continue;
        }
        if e.count_incomplete || e.count_uncertain {
            complete = false;
            if e.last.is_none() {
                continue;
            }
        }
        let (tokens, count, timestamp) =
            groups
                .entry((e.date, &e.model))
                .or_insert((Tokens::default(), 0usize, ""));
        tokens.add(e.delta);
        *count += 1;
        *timestamp = (*timestamp).max(e.timestamp.as_str());
    }
    let rows: Vec<_> = groups.into_iter().map(|((date, model), (tokens, calls, at))| {
        json!({"dateKey":date.to_string(),"model":model,"usage":tokens.value(),"calls":calls,"timestamp":at})
    }).collect();
    json!({"status":"ok","dailyVersion":1,"complete":complete,"session_id":id,"rows":rows,"bytesRead":bytes})
}

pub fn thread_daily(home: &Path, session: &str) -> Value {
    static CACHE: OnceLock<Mutex<DailyCache>> = OnceLock::new();
    let (Ok(home), Some(id)) = (
        fs::canonicalize(home),
        super::super::normalize_session_id(session),
    ) else {
        return json!({"status":"unavailable","dailyVersion":1});
    };
    let mut cache = CACHE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    cache
        .read(home, &id, Local::now().date_naive())
        .unwrap_or_else(|_| json!({"status":"failed","dailyVersion":1}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const ID: &str = "00000000-0000-4000-8000-000000000072";
    const PART: &str = "00000000-0000-4000-8000-000000000073";

    fn tokens(input: u64) -> Value {
        json!({"input_tokens":input,"cached_input_tokens":input/2,"output_tokens":input/10,
            "total_tokens":input+input/10,"reasoning_output_tokens":input/20})
    }

    fn fixture() -> (tempfile::TempDir, PathBuf, String) {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sessions")).unwrap();
        let path = dir
            .path()
            .join(format!("sessions/rollout-2026-01-01T00-00-00-{ID}.jsonl"));
        let now = Local::now().to_rfc3339();
        (dir, path, now)
    }

    fn header(id: &str, now: &str) -> String {
        let meta = json!({"type":"session_meta","payload":{"id":id}});
        let turn =
            json!({"type":"turn_context","timestamp":now,"payload":{"turn_id":"t","model":"m"}});
        format!("{meta}\n{turn}\n")
    }

    fn count(at: &str, total: u64, last: u64) -> String {
        let row = json!({"type":"event_msg","timestamp":at,"payload":{"type":"token_count",
            "info":{"total_token_usage":tokens(total),"last_token_usage":tokens(last)}}});
        format!("{row}\n")
    }

    #[test]
    fn repeated_notifications_and_appends_read_only_new_bytes() {
        let (dir, path, now) = fixture();
        let earlier = (Local::now() - Days::days(1)).to_rfc3339();
        let text = header(ID, &earlier)
            + &count(&earlier, 1000, 1000)
            + &count(&now, 1100, 100)
            + &count(&now, 1100, 100);
        fs::write(&path, &text).unwrap();
        let home = fs::canonicalize(dir.path()).unwrap();
        let mut cache = DailyCache::default();
        let mut read = || {
            cache
                .read(home.clone(), ID, Local::now().date_naive())
                .unwrap()
        };
        let result = read();
        assert_eq!(result["rows"][1]["usage"]["totalTokens"], 110, "{result}");
        assert_eq!(result["rows"][1]["calls"], 1);
        assert_eq!(read()["bytesRead"], 0);
        let append = count(&now, 1300, 200);
        let mut out = fs::OpenOptions::new().append(true).open(&path).unwrap();
        out.write_all(append.trim_end().as_bytes()).unwrap();
        assert_eq!(read()["status"], "pending");
        out.write_all(b"\n").unwrap();
        let result = read();
        assert_eq!(result["bytesRead"], 1);
        assert_eq!(result["rows"][1]["usage"]["totalTokens"], 330);
        assert_eq!(result["rows"][1]["usage"]["cachedInputTokens"], 150);
        assert_eq!(result["rows"][1]["usage"]["reasoningOutputTokens"], 15);
        fs::write(&path, header(ID, &now) + &count(&now, 20, 20)).unwrap();
        assert_eq!(read()["rows"][0]["usage"]["totalTokens"], 22);
    }

    #[test]
    fn receipts_fill_a_missing_counter_without_replaying_copies_or_inherited_totals() {
        let (dir, path, now) = fixture();
        let receipt = |response: &str, total, last| {
            let row = json!({"type":"token_usage_record","timestamp":now,"payload":{
                "thread_id":ID,"turn_id":"t","response_id":response,
                "thread_token_usage":tokens(total),"usage":tokens(last)}});
            format!("{row}\n")
        };
        let text = header(ID, &now)
            + &receipt("a", 1100, 100)
            + &count(&now, 1100, 100)
            + &receipt("b", 1300, 200)
            + &receipt("b", 1300, 200)
            + &receipt("c", 1350, 50)
            + &count(&now, 1150, 50);
        fs::write(&path, &text).unwrap();
        let archive = dir.path().join("archived_sessions");
        fs::create_dir_all(&archive).unwrap();
        fs::copy(&path, archive.join(path.file_name().unwrap())).unwrap();
        let part = path.with_file_name(format!("rollout-next-{ID}_{PART}.jsonl"));
        fs::write(
            part,
            header(ID, &now).replace("\"t\"", "\"next\"") + &count(&now, 1400, 50),
        )
        .unwrap();
        let result = thread_daily(dir.path(), ID);
        assert_eq!(result["rows"][0]["usage"]["totalTokens"], 440, "{result}");
        assert_eq!(result["rows"][0]["calls"], 4);
        assert!(!result.to_string().contains("rollout-"));
    }

    #[test]
    fn wrong_session_or_untrusted_path_never_returns_rows() {
        let (dir, path, now) = fixture();
        fs::write(path, header(PART, &now) + &count(&now, 20, 20)).unwrap();
        for key in [ID, "../sessions", "remote:fake", ""] {
            assert!(thread_daily(dir.path(), key).get("rows").is_none());
        }
    }
}
