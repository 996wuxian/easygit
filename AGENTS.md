# easygit 项目协作约定

## 版本升级与发布前检查

当 wuxian 要求“版本号 + 1、同步版本号、推送到仓库”或同类发布操作时，必须先同步版本，再对本次准备发布的完整代码执行以下检查。**全部通过后才能提交并推送**，即使本次只改版本号也一样。

### 1. 确认范围并同步版本

- 先检查 `git status -sb`、当前分支、远端和待发布提交。保留无关改动，确保验证的代码与将推送的内容一致。
- 每次发布前重新核对 `.github/workflows/release.yml`、`.github/workflows/ci.yml`、`package.json` 和 `src-tauri/tauri.conf.json`。工作流有变化时，按最新流程补齐检查。
- 默认将 `package.json` 的补丁版本加 1。修复同一版本的失败重试时沿用目标版本，除非用户明确要求再次升级。
- 在仓库根目录运行 `node scripts/sync-version.mjs`，核对 `package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`，同步更新 `README.md` 版本徽章和替代文本。
- 核对目标版本是否已有正式安装包，避免重复发布。若使用标签，确保标签为 `v<版本号>`。

### 2. 按 Windows 发布环境执行完整检查

使用符合项目要求的 Node.js 22、npm、Rust stable、rustfmt、Clippy 和 `x86_64-pc-windows-msvc` 目标。在仓库根目录按顺序执行。优先在包含全部待发布改动的独立工作副本运行 `npm ci`，避免清空日常开发环境的 pnpm 依赖。

```powershell
npm ci
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败' }
npm run test:release
if ($LASTEXITCODE -ne 0) { throw '发布脚本测试失败' }
npm run sync:version -- --check
if ($LASTEXITCODE -ne 0) { throw '版本不一致' }
npm test
if ($LASTEXITCODE -ne 0) { throw '前端测试失败' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'TypeScript 检查或前端生产构建失败' }
cargo fmt --manifest-path src-tauri/Cargo.toml --check
if ($LASTEXITCODE -ne 0) { throw 'Rust 格式检查失败' }
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
if ($LASTEXITCODE -ne 0) { throw 'Clippy 检查失败' }
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=4
if ($LASTEXITCODE -ne 0) { throw 'Rust 测试失败' }
```

- 当前 `npm test` 和 `npm run build` 合起来覆盖 CI 的 `npm run check`。必须运行全量测试，不能只跑本次改动相关的用例。特别注意 `git diff --check` 无法替代 `cargo fmt --check`。
- 任一检查失败、跳过或无法执行时，暂停提交和推送。定位原因，在任务范围内修复后对最终待发布代码重新跑完整检查。仍有阻塞时，向 wuxian 说明失败命令、原因和未完成项。

### 3. 提交、推送与发布核验

- 复核 `git diff --check`、`git diff --cached --check` 和提交文件清单。检查后若待发布内容变化，重新验证。推送后核对本地与远端提交 SHA。
- 更新签名密钥由 GitHub Actions 在发布环境中校验，不读取、打印或提交密钥。区分本地检查通过、远端构建成功和正式发布成功。
- 核对新提交对应的 CI 和 Release Windows 运行记录。仅修改源码可能不会触发发布。需要重新发布时，在修复后的 `main` 上手动触发 `release.yml`，不要重跑旧提交。
- 汇报实际执行的检查、版本、提交链接和工作流状态。确认正式发布时，核对 Release 非草稿且包含对应版本的安装包、签名和 `latest.json`。
