這裡的 workflow 不會自動執行（放在 `publish-workflows/`，不在 `.github/workflows/`）。要啟用發版流程時，
把 `release.yml` 複製到 repo 根目錄的 `.github/workflows/`：推上 `v*` tag 後會在根目錄測試整個 monorepo、
發佈 Docker 映像（ghcr.io）與含 `packages/` 的 Release 壓縮檔。發版前先在根目錄執行 `npm run release`。
