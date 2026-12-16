<div align="center">
  <img src="public/icons/icon-128.png" width="56" height="56" alt="" />
  <h1>EgoHeader</h1>
  <p>在 Ego Lite 和 Chrome 中，为每个窗口单独设置请求头。<br />
  Set request headers per window in Ego Lite and Chrome.</p>
  <p>
    <a href="docs/guide.zh-CN.md">中文指南</a> ·
    <a href="docs/guide.en.md">English guide</a> ·
    <a href="docs/cli.md">Agent CLI</a>
  </p>
  <img src="docs/images/popup-headers.png" width="480" alt="联调窗口的请求头配置 / Two active headers in one test window" />
</div>

## 快速开始 · Quick start

Node.js 22+ · pnpm 10+

```bash
git clone https://github.com/Julian0197/ego-header.git
cd ego-header
pnpm install --frozen-lockfile
pnpm run build
```

打开 `chrome://extensions` → **开发者模式** → **加载已解压的扩展程序** → 选择 `dist/`。<br />
Open `chrome://extensions` → **Developer mode** → **Load unpacked** → select `dist/`.

在 **Filter** 中先限定域名，再添加请求头。默认范围是当前窗口的所有网站。<br />
Set a domain in **Filter** before adding headers. The default covers every site in the window.

<p align="center"><sub><a href="docs/guide.zh-CN.md#本地开发">本地开发</a> · <a href="docs/guide.en.md#development">Development</a> · MIT</sub></p>
