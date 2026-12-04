# 接口说明（随站点更新可能变化）

基址 `https://aw.aoscdn.com/app/picwish`，`Authorization: Bearer <passport_api_token>`，
所有请求带 `product_id=482&language=zh`。

| 用途 | 接口 |
|---|---|
| 额度 | `GET vips/all-free-counts` |
| 建会话 | `POST image/conversations` |
| 一句话出图 | `POST tasks/login/image-messages` |
| 批量查任务 | `GET tasks/login/image-messages/batch?task_ids=` |
| 队列 | `GET image/conversations/task-queue` |
| 会话列表/详情 | `GET image/conversations`、`GET image/conversations/{id}` |
| 套图：AI 写提示词 | `POST tasks/login/suite/prompt` → `GET tasks/login/suite/prompt/{task_id}` |
| 套图：出图 | `POST tasks/login/suite` → `GET tasks/login/suite/{task_id}` |
| 套图：推荐场景 | `POST tasks/login/suite/recommend` → `GET tasks/login/suite/recommend/{task_id}` |
| 详情图：写提示词 | `POST tasks/login/suite/prompt`（`from=detail-custom-prompt`） |
| 详情图：出图 | `POST tasks/login/suite`（`from=design-detail`，结果按场景放在 `items`） |
| 抠图 | `POST tasks/login/segmentation` → `GET tasks/login/segmentation/{task_id}` |
| 变清晰 | `POST tasks/login/scale` → `GET tasks/login/scale/{task_id}` |
| 高清修复 | `POST tasks/login/scale-pro` → `GET tasks/login/scale-pro/{task_id}` |
| 商品还原/白底 | `POST tasks/login/external/gem-image-edit` → `GET tasks/login/external/gem-image-edit/{task_id}` |
| 幽灵模特 / 平铺图 | `POST tasks/login/external/gem-image-edit`（`from=ghost-model` / `flat-lay`，`model_type=195`） |
| 去褶皱 | `POST tasks/login/external/remove-wrinkle` → `GET tasks/login/external/remove-wrinkle/{task_id}` |
| 图像扩展 | `POST tasks/login/self-image-expand` → `GET tasks/login/self-image-expand/{task_id}` |
| 图片翻译 | `POST tasks/login/external/image-translate` → `GET tasks/login/external/image-translate/{task_id}` |
| AI 换背景 | `POST tasks/login/background` → `GET tasks/login/background/{task_id}` |
| 去水印 | `POST tasks/login/auto-watermark-image` → `GET tasks/login/auto-watermark-image/{task_id}` |
| 去杂物 | `POST tasks/login/object-refine` → `GET tasks/login/object-refine/{task_id}` |
| 上色 | `POST tasks/login/colorization` → `GET tasks/login/colorization/{task_id}` |
| 格式转换 | `POST tasks/image-conversion` → `GET tasks/image-conversion/{task_id}` |
| 上传授权 | `POST authorizations/oss`（STS，随后 PUT 到 OSS 带 `x-oss-callback` 换 `resource_id`） |

生成结果轮询到 `state=1`（或 `progress=100`）后，`answer[].file` 即图片 URL（OSS 签名约 2 小时有效）。
