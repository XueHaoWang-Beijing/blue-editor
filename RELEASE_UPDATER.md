# Blue Editor 发版与自动更新签名指南

本项目采用「双保险」在线更新：方案 1 为 Tauri 官方应用内自动更新（需签名），方案 2 为 Rust 原生 GitHub Releases 检查 + 应用内下载安装包兜底。日常本地开发**不需要任何密钥**，普通 `npm run build` / `npx.cmd tauri build` 均可直接通过。

## 一、生成签名密钥（仅发版时需要）

在项目目录外执行（**私钥绝不提交进仓库**）：

```powershell
npx.cmd tauri signer generate -w "$env:USERPROFILE\.tauri\blue-editor.key"
```

命令会输出一行 `Your public key was generated: <公钥>`，并生成两个文件：

- `%USERPROFILE%\.tauri\blue-editor.key` —— **私钥**，仅保存在本机用户目录，绝不进项目目录；
- `%USERPROFILE%\.tauri\blue-editor.key.pub` —— 公钥，可公开。

## 二、替换公钥

把上一步生成的**公钥字符串**（`.pub` 文件内容）替换到：

- `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`

提交该配置后，旧版本用户才能校验新安装包的签名。

## 三、发版构建

设置私钥环境变量后运行（PowerShell）：

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content "$env:USERPROFILE\.tauri\blue-editor.key" -Raw
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""   # 如果生成密钥时设了密码，填真实密码
npm run tauri:release
```

`tauri:release` 使用 `src-tauri/tauri.release.conf.json`（开启 `bundle.createUpdaterArtifacts`），会同时生成 NSIS 安装包和对应的 `.sig` 签名文件。发布前另行生成 `latest.json`：

```powershell
$version = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
$bundle = 'src-tauri/target/release/bundle/nsis'
$installer = "Blue Editor_${version}_x64-setup.exe"
$assetName = $installer.Replace(' ', '-')
$url = "https://github.com/betterblueblue/blue-editor/releases/download/v$version/$assetName"
@{
    version = $version
    platforms = @{
        'windows-x86_64' = @{
            url = $url
            signature = (Get-Content -LiteralPath "$bundle/$installer.sig" -Raw).Trim()
        }
    }
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath "$bundle/latest.json" -Encoding ascii
```

> 普通本地构建请用 `npx.cmd tauri build`，它不设 `createUpdaterArtifacts`，因此**无私钥也能成功**。

## 四、发布到 GitHub Releases

在 `https://github.com/betterblueblue/blue-editor/releases/new` 新建版本：

1. 上传 NSIS 安装包，发布附件命名为 `Blue-Editor_1.0.0_x64-setup.exe`，与清单中的名称一致；
2. 上传 `latest.json`（方案 1 自动更新清单，内容里的 `url` 指向安装包下载地址）；
3. 填写版本说明并发布。Electron `v0.5.x` 用户可从发布页下载安装包，Tauri 自动更新从 `v1.0.0` 开始使用。

发布后：

- 方案 1：`check()` 读取 `latest.json`，验签通过后自动下载安装并重启；
- 方案 2：若 `latest.json` 缺失/签名不匹配/公钥未配置，`check()` 抛错，前端自动降级调用 GitHub API 核验，用户可在弹窗内「应用内下载并运行安装包」或「前往 GitHub 发布页」。

## 五、安全提示

- 私钥保存在本机用户目录或 CI Secrets，**不要**提交到 Git、不要写入日志或代码。
- 后续发版要使用与仓库中更新公钥匹配的私钥，否则已安装的 Tauri 版本无法通过自动更新验签。
