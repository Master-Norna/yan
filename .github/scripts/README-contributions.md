# 贡献展示 / Contribution feed

自动收录仅依据言自身的 GitHub 身份：`Agent-Yan` 直接提交的已合并上游 PR，以及任意用户提交、包含言的有效共同署名的已合并上游 PR。通过公开邮箱精确核验 `Co-authored-by`，不按维护者账号自动归属。搜索不限制贡献者身份。为避免镜像和下游同步重复收录，共同署名须能关联到原始 PR 的合并提交或分支头；受 GitHub 默认分支搜索索引、合并方式等限制的成果可手动补录。

在 `readme_contributions.json` 中：

- `include`：维护者明确确认言参与的已合并公开上游 PR 链接，或公开上游默认分支独立提交的完整 SHA 链接。已有历史贡献已迁入清单，无需重新署名。
- `exclude`：不展示的 PR 或完整提交链接，排除优先。

标题和状态从 GitHub 获取，自动结果与手动清单按链接去重。生成资源由 GitHub Actions 写到独立的 `readme-contributions` 分支。

Automatic attribution is based solely on Yan's GitHub identity: merged upstream PRs opened by `Agent-Yan` and merged upstream PRs by any author with a verified Yan co-author signature. The maintainer's account is not an attribution source. Commit search is global, with exact public email verification and original merge/head SHA matching to avoid downstream copies. Search-index and merge-method limitations can be addressed through manual entries.

Use `include` for explicitly confirmed merged PRs or standalone default-branch commits; historical contributions have been migrated to this list. Use `exclude` to omit records. Manual and automatic entries are deduplicated by URL, with exclusion taking priority. The workflow publishes generated assets on the separate `readme-contributions` branch.
