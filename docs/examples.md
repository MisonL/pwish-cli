# 例子

```bash
# 白底主图
pwish gen "纯白色背景，商品居中占画面85%，柔和影棚光，高细节" -i ./mug.jpg -m gpt-image-2 -r 1:1 -s 2K

# 电商套图：亚马逊，5 个可用场景里的 3 个
pwish suite -i ./mug.jpg --selling "简约白瓷马克杯 350ml，可微波加热" \
  --site amazon --scenes main,selling,material

# 电商详情图：海报 + 卖点 + 细节 三个模块
pwish detail -i ./mug.jpg --selling "简约白瓷马克杯 350ml，可微波加热" \
  --site amazon --scenes poster,feature,detail -o out/detail

# 一次出 3 张备选
pwish gen "白底商品图，柔和阴影" -i ./mug.jpg -n 3 -o out/v1

# 竖图改成 16:9 横版（电商主图 / 详情页头图）
pwish expand ./mug.jpg --to 16:9 -o out/wide

# 服装图：一件衣服 → 幽灵模特 / 平铺图（各一张，可用 --ratio 指定画幅）
pwish mannequin ./dress.jpg --ratio 3:4 -o out/ghost
pwish flatlay ./dress.jpg --ratio 1:1 -o out/flat

# 商品还原：商品图 + 参考图（两张，服务端硬性要求）
pwish whitebg -i ./product.jpg -i ./reference.jpg -o out/clean

# 一个目录里的商品图全部抠成透明底
# 同一张图被重复传入（目录里已包含、又单独写一遍）只处理一次，不会重复扣额度
pwish batch cutout ./photos -o out/cut --concurrency 2

# 同一套提示词，给每张商品图各出一张图
pwish batch gen ./photos --prompt "白底商品图，柔和影棚光" -m nano-banana-pro -o out/gen

# 每张图配不同提示词：每行对应一张，顺序与文件名排序一致
pwish batch gen ./photos --prompt-file prompts.txt -o out/gen

# 中文海报换成英文版（文字替换，版式保留）
pwish translate ./poster.jpg --from CHS --to ENG -o out/en
# 注意：--from auto 服务端不支持（会 task failed），要按实际语种传 CHS / ENG 等

# 商品图：抠透明底 → 换场景背景
pwish cutout ./mug.jpg -o out/cut
pwish bg ./mug.jpg --prompt "浅灰水泥台面，右侧窗光，浅景深" -o out/bg

# 老图修复三连：变清晰 → 上色 → 去水印
pwish restore ./old.jpg -o out/fix
pwish colorize ./old.jpg -o out/fix
pwish dewatermark ./old.jpg -o out/fix
```
