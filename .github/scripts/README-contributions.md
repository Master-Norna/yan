# 贡献展示 / Contribution feed

自动收录两个账号提交的已合并上游 PR，以及能由公开署名或作者身份关联到原始 PR 合并提交 / 分支头的成果。复制到镜像或下游同步 PR 的历史提交不自动收录；无法可靠关联到原始 PR 的多提交贡献、早期未署名成果、独立提交可人工补录。

在 `readme_contributions.json` 中：

- `include`：填写已合并的公开上游 PR 链接，或公开上游默认分支独立提交的完整 SHA 链接。
- `exclude`：填写不展示的 PR 或完整提交链接，排除优先。

标题和状态从 GitHub 获取，按链接去重。无需维护卡片内容。生成资源由 GitHub Actions 写到独立的 `readme-contributions` 分支。

Automatic discovery includes merged upstream PRs by both accounts and original merged PRs identifiable by the credited commit's merge or head SHA. Copied commits and downstream synchronization PRs are not automatically credited. Use `include` for eligible merged PRs or standalone default-branch commits that need manual attribution; `exclude` wins. The workflow writes generated assets to the separate `readme-contributions` branch.
