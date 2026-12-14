# 命令

```bash
pwish whoami                          # 当前账号：会员身份 + 算粒
pwish quota                           # 额度总览：生图模型 / 设计任务 / 图片工具
pwish quota --json                    # 机器可读，含会员到期与算粒字段
# 结构：{ userId, membership{isVip,licenseType,expiredAt}, credits{free,allFree,...},
#        models{<模型>: 剩余次数}, designer{suite,detail,edit,text2img}, tools{<工具>: 剩余次数},
#        toolFlags{<工具>: {free, noBlock}} }
# 注意 tools.<工具> 只是计数：free=true 的工具（convert / dewatermark）计数为 0
# 也能正常用，脚本别按 tools.convert === 0 判定不可用——要看 toolFlags.convert.free
pwish models                          # 模型 / 比例 / 清晰度表
pwish help --json                     # 机器可读的命令目录（含退出码表与环境变量）
pwish --version --json                # {name, version}

pwish gen "提示词" -i 参考图 [-m 模型] [-r 比例] [-s 2K] [--mode economy|stable] [-n 张数] [-o 目录]
pwish suite -i 商品图 [--selling "卖点"] [--site amazon] [--scenes main,core,selling,material,person]
pwish detail -i 商品图 --selling "卖点" [--scenes poster,highlights,feature,detail]

pwish cutout ./photo.jpg              # 抠图 → 透明底 PNG
pwish upscale ./photo.jpg [--type photo|general|text] [--scale 2]
pwish restore ./photo.jpg             # 高清修复（模糊 / 低清 / 老照片）
pwish whitebg -i ./p.jpg -i ./ref.jpg # 商品还原/白底（服务端要求正好 2 张图）
pwish mannequin ./shirt.jpg           # 幽灵模特：服装 3D 图 / 隐形人台
pwish flatlay ./shirt.jpg             # 平铺图：俯拍铺平
pwish wrinkle ./shirt.jpg             # 去衣服褶皱
pwish expand ./photo.jpg --to 16:9    # 图像扩展：自动算四边外扩量
pwish translate ./poster.jpg --to ENG # 图片翻译：保留版式替换文字
pwish batch cutout ./photos -o out/cut   # 批量抠图（目录里所有图片；TTY 下显示 N/M 进度与预计剩余时间）
pwish batch gen ./photos --prompt "白底商品图"   # 批量生图
pwish batch cutout ./photos --skip-existing      # 中断后重跑：跳过已成功的图，不重复扣额度

# 先看会花多少，确认后再跑（不上传、不建任务）
pwish suite -i ./p.jpg --selling "保温杯" --dry-run
pwish batch cutout ./photos --dry-run
pwish bg ./product.jpg --prompt "白色大理石台面"
pwish dewatermark ./photo.jpg
pwish erase ./photo.jpg --mask ./mask.png [--strength 3]
pwish colorize ./bw-photo.jpg
pwish convert ./photo.png --format webp   # 可选 jpg/png/webp/bmp/gif

pwish history [--limit 20] [--all]   # --json: {items, truncated, total, returned, error?}
pwish show <conversation_id>
pwish task <id> [...]                    # 对话任务 / 套图 / 详情图 / 会话 id 都能查
pwish download <id> [-o 目录]           # 同上，三种 id 都可重新下载（show 给的 message_id 也认）
pwish queue
```

### 保留期：任务详情 1 小时，会话更久

站点对**任务详情只保留 1 小时**（工具、生图的 `task <id>` 都一样），超过后报
「未找到 / 任务已过期」。但**会话记录保留更久**，所以过期后的正确姿势是：

```bash
pwish history                          # 找会话（会话 id 长期有效）
pwish show <conversation_id>           # 会话里的每条 message 与图片 URL
pwish download <conversation_id> -o dir  # 按会话整体重下
```

另外 OSS 图片 URL 本身有签名有效期（约 2 小时），拿到 URL 后尽快下载到本地。

全局开关：`--json`（机器可读）、`-o/--out`（输出目录，默认 `out/`；开头写 `~` 或 `~/` 会展开成家目录，
`~user` 这种**不展开**——别指望它解析别人的主目录）、`--version`（版本号）、
`--quiet`（只输出结果行）、`--dry-run`（预估消耗，不上传不建任务）、`--force`（跳过额度预检）。

命令别名：`me`=whoami、`credits`=quota、`draw`/`create`=gen、`taotu`=suite、`xiangqing`=detail、
`ls`=history、`dl`=download。

`--mode` 支持 `economy`（默认）与 `stable`。**`gen` 里只有 `gpt-image-2` 与 nano-banana 系列会把
`pattern` 下发给服务端**（gpt-image-1.5 / seedream / flux 传了无效）；**套图 / 详情图无条件下发**，
不受此限制。`stable` 的出图效果与计费差异尚未实测。
