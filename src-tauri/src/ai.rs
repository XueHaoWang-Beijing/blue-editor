// 可选 AI 写作副驾

/// 可选 AI 写作副驾：仅在用户主动调用且已配置端点时发请求，默认完全离线
#[tauri::command]
pub fn ai_complete(
    endpoint: String,
    api_key: String,
    model: String,
    system_prompt: String,
    user_text: String,
) -> Result<String, String> {
    let base = endpoint.trim().trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("AI 接口地址必须以 http:// 或 https:// 开头".to_string());
    }
    let url = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{base}/chat/completions")
    };
    let body = serde_json::json!({
        "model": model,
        "temperature": 0.4,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_text }
        ]
    });

    let mut req = ureq::post(&url)
        .timeout(std::time::Duration::from_secs(45))
        .set("Content-Type", "application/json");
    if !api_key.trim().is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", api_key.trim()));
    }

    let resp = req
        .send_json(body)
        .map_err(|e| format!("AI 请求失败: {e}"))?;
    let val: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 AI 返回失败: {e}"))?;
    val["choices"][0]["message"]["content"]
        .as_str()
        .map(|s| s.trim().to_string())
        .ok_or_else(|| "AI 返回内容为空".to_string())
}
