# Honkai Academy 2 Illustrated Guide

崩坏学园 2 本地图鉴资源仓库，为 [bh2-plugin](https://github.com/l52312516-cell/bh2-plugin) 提供角色、武器和图片资源。

## 内容

- `data/catalog.json`：图鉴索引
- `resources/img/character/`：角色图片
- `resources/img/weapon/`：武器图片
- `manifest.json`：版本、条目数量和校验信息
- `scripts/`：图鉴构建、导入和打包脚本

## 生成发布包

```bash
node ./scripts/package-release.mjs
```

生成文件：

```text
release/Honkai-Academy-2-Illustrated-Guide.zip
```

创建 GitHub Release 后，将该 ZIP 作为附件上传。文件名不要修改。

## 插件更新

Bot 主人发送以下命令即可下载并部署最新图鉴：

```text
#BH2图鉴更新
```

插件也支持直接从仓库 `main` 分支读取展开后的资源，或读取仓库根目录中的同名 ZIP。

## 来源说明

图鉴资料主要整理自崩坏学园 2 Fandom Wiki 和萌娘百科。相关文本与图片版权归原作者或权利人所有，使用和再发布时请遵守来源站点的许可要求。
