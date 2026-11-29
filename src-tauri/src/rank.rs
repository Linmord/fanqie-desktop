// 书城榜单：与 internal/webapi/rank.go 保持同一套口径。
//
// App 的「排行榜」是一个 show_type=117 的 cell，一个 cell 按 cell_sub_id 分出多个榜，
// 每个榜服务端固定给 30 本。cell/change 的 offset / limit / cell_gender 都无效，
// 所以榜内不翻页，只有「换一批」走 ranklist/random 才能换出别的书。

use serde_json::{json, Value};

use crate::util::{str_of, truthy};
use crate::webapi::{empty_result, normalize_book, web_request};

const RANK_CELL_ID: &str = "6800923207869136909"; // 排行榜：推荐/完本/番茄/黑马/热搜
const AUDIO_CELL_ID: &str = "6812858334333370375"; // 听书榜：热播

pub struct RankBoard {
    pub id: &'static str,
    pub name: &'static str,
    pub desc: &'static str,
    pub group: &'static str,
    cell: Option<&'static str>,
    sub: i64,
}

const fn board(
    id: &'static str,
    name: &'static str,
    desc: &'static str,
    group: &'static str,
) -> RankBoard {
    RankBoard {
        id,
        name,
        desc,
        group,
        cell: None,
        sub: 0,
    }
}

const fn cell_board(
    id: &'static str,
    name: &'static str,
    desc: &'static str,
    group: &'static str,
    cell: &'static str,
    sub: i64,
) -> RankBoard {
    RankBoard {
        id,
        name,
        desc,
        group,
        cell: Some(cell),
        sub,
    }
}

const BOARDS: &[RankBoard] = &[
    cell_board(
        "recommend",
        "推荐榜",
        "根据实时阅读热度排行 | 实时更新",
        "main",
        RANK_CELL_ID,
        0,
    ),
    cell_board(
        "finish",
        "完本榜",
        "根据实时阅读人气排行 | 实时更新",
        "main",
        RANK_CELL_ID,
        1,
    ),
    cell_board(
        "tomato",
        "番茄榜",
        "番茄小说官方权威榜单",
        "main",
        RANK_CELL_ID,
        2,
    ),
    cell_board(
        "dark_horse",
        "黑马榜",
        "根据昨日新增阅读人数排行",
        "main",
        RANK_CELL_ID,
        3,
    ),
    cell_board(
        "hot_search",
        "热搜榜",
        "根据昨日搜索次数排行",
        "main",
        RANK_CELL_ID,
        4,
    ),
    cell_board(
        "audio_hot",
        "听书榜",
        "根据实时听书热度排行 | 实时更新",
        "main",
        AUDIO_CELL_ID,
        0,
    ),
    board("top", "巅峰榜", "番茄综合得分排行", "main"),
    cell_board(
        "male_pick",
        "男频高分",
        "男频口碑好书",
        "pick",
        "6862907148259557384",
        0,
    ),
    cell_board(
        "male_new",
        "男频新上",
        "最新上架 · 热门飙升",
        "pick",
        "6862911337765273608",
        0,
    ),
    cell_board(
        "female_pick",
        "女频高分",
        "女频口碑好书",
        "pick",
        "6862908054241804295",
        0,
    ),
    cell_board(
        "female_new",
        "女频新上",
        "最新上架 · 热门飙升",
        "pick",
        "6862913558984785934",
        0,
    ),
    board("random", "换一批", "随机换一批热门书 | 每次不同", "pick"),
];

/// 榜单目录（不含书），前端据此渲染 tab
pub fn get_rank_boards() -> Value {
    Value::Array(
        BOARDS
            .iter()
            .map(|b| json!({ "id": b.id, "name": b.name, "desc": b.desc, "group": b.group }))
            .collect(),
    )
}

pub async fn get_rank_board(id: &str, limit: i64) -> Value {
    let board = match BOARDS.iter().find(|b| b.id == id.trim()) {
        Some(b) => b,
        None => return empty_result(),
    };
    match board.id {
        "top" => fetch_top().await,
        "random" => fetch_random(limit).await,
        _ => fetch_cell(board).await,
    }
}

async fn fetch_cell(b: &RankBoard) -> Value {
    let cell = match b.cell {
        Some(c) => c,
        None => return empty_result(),
    };
    let path = format!(
        "/reading/bookapi/bookmall/cell/change/v:version/?aid=1967&iid=0&version_code=57700&update_version_code=57700&cell_gender=1&change_type=1&cell_id={cell}&cell_sub_id={}&offset=0&limit=30",
        b.sub
    );
    let run = async {
        let (text, _) = web_request(&path).await?;
        let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let view = &v["data"]["cell_view"];
        let first = &view["cell_data"][0];
        // 男频女频那几个 cell 的书直接挂在 view.book_data 上
        let raw = if truthy(&first["book_data"]) {
            &first["book_data"]
        } else {
            &view["book_data"]
        };
        let books: Vec<Value> = raw
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or(&[])
            .iter()
            .filter_map(normalize_book)
            .collect();
        let cell_name = first["cell_name"].as_str().unwrap_or("");
        let name = if cell_name.is_empty() {
            b.name
        } else {
            cell_name
        };
        let alias = first["cell_alias"].as_str().unwrap_or("");
        let desc = if alias.is_empty() { b.desc } else { alias };
        Ok::<Value, String>(json!({
            "id": b.id, "name": name, "desc": desc,
            "books": books, "total": raw.as_array().map(|a| a.len()).unwrap_or(0), "hasMore": false
        }))
    };
    run.await.unwrap_or_else(|e| {
        eprintln!("RankBoard {b_id} error: {e}", b_id = b.id);
        empty_result()
    })
}

/// 巅峰榜：官网首页的综合得分排行，30 本、不分页、文字是明文
async fn fetch_top() -> Value {
    let run = async {
        let (text, _) =
            web_request("/api/author/misc/top_book_list/v1/?limit=200&offset=0").await?;
        let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let list = v["book_list"].as_array().cloned().unwrap_or_default();
        let books: Vec<Value> = list.iter().filter_map(normalize_book).collect();
        Ok::<Value, String>(json!({
            "id": "top", "name": "巅峰榜", "desc": "番茄综合得分排行 | 实时更新",
            "books": books, "total": list.len(), "hasMore": false
        }))
    };
    run.await.unwrap_or_else(|e| {
        eprintln!("RankBoard top error: {e}");
        empty_result()
    })
}

/// 「换一批」：ranklist/random 每次给一批不同的书（15 本），limit 大时多拉几轮去重
async fn fetch_random(limit: i64) -> Value {
    let want = if limit <= 0 { 15 } else { limit };
    let rounds = if want > 15 { 3 } else { 1 };
    let mut books: Vec<Value> = Vec::new();
    for _ in 0..rounds {
        let path = "/reading/bookapi/ranklist/random/v:version/?aid=1967&iid=0&version_code=57700&update_version_code=57700&rank_name=popular&limit=15";
        let run = async {
            let (text, _) = web_request(path).await?;
            let v: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            Ok::<Value, String>(v)
        };
        if let Ok(v) = run.await {
            for raw in v["data"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
                if let Some(b) = normalize_book(raw) {
                    let id = str_of(&b["id"]);
                    if !books.iter().any(|x| str_of(&x["id"]) == id) {
                        books.push(b);
                    }
                }
            }
        }
        if books.len() >= want as usize {
            break;
        }
    }
    let total = books.len();
    json!({
        "id": "random", "name": "换一批", "desc": "随机换一批热门书 | 每次不同",
        "books": books, "total": total, "hasMore": false
    })
}
