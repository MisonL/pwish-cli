# 模型

| key | id | 说明 |
|---|---|---|
| `gemini-3` | 6 | 电商模型 3.0（最强，10-20 算粒/张） |
| `nano-banana-pro` | 72 | 电商模型 2.0 |
| `nano-banana-2-lite` | 61 | 电商模型 1.0（最便宜） |
| `gpt-image-2` | 195 | GPT Image 2（补贴通用模型，3-5 算粒/张） |
| `gpt-image-2-flare` | 89 | GPT Image 2 Flare |
| `gpt-image-1.5` | 190 | GPT Image 1.5 |
| `gpt-image-1` | 83 | GPT Image 1 |
| `gemini-2.5` | 154 | Gemini 2.5 Flash Image |
| `seedream-5-pro` | 78 | Seedream 5 Pro |
| `seedream-5-flash` | 79 | Seedream 5 Flash |
| `seedream-5.5` | 94 | Seedream 5.5 |
| `jimeng-4.5` | 41 | 即梦 4.5 |
| `jimeng-4.0` | 4 | 即梦 4.0 |
| `google` | 5 | Google 原生生图 |
| `flux` | 1 | FLUX |

比例：`auto 1:1 2:3 3:2 3:4 4:3 9:16 16:9 970:600`；清晰度：`1K 2K 2K+ 4K`（→ standard/high/super）。

### 场景（`--scenes`）

电商套图支持 5 个场景：`main`(白底主图) `core`(核心卖点图) `selling`(卖点图) `material`(材质图) `person`(模特展示图)。
站点 UI 还有「场景展示图」「多场景拼图」两个选项，其接口参数尚未确认，CLI 暂不支持。

> 注意：场景**参数与请求结构**是按站点接口实现并校验过的，但套图整体**尚未取得真实成功样本**
> （账号算粒为 0，实测会被 `CREDIT_NOT_ENOUGH` 拦下），详见 [验证状态](verification.md)。
