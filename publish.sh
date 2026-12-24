#!/usr/bin/env bash
# =============================================================================
# publish.sh —— 一键提交并推送到 GitHub
#
# 用法：
#   ./publish.sh "提交说明"        # 提交 + 推送
#   ./publish.sh "说明" --bump 1.5 # 同时把版本号升到 1.5
#   ./publish.sh --dry-run "说明"   # 只看会提交什么，不真的执行
#
# 它做的事（对应视频里的四步）：
#   1. git add .            把改动放进暂存区
#   2. git commit -m "..."  提交到本地仓库
#   3. git remote add/set-url origin   关联远程仓库
#   4. git push -u origin main        推送到远程并建立跟踪关系
#
# 另外自动做两件事：
#   · 跑一次构建，把实验数据内联进 index.html
#   · 跑一次测试，测试不过就不提交
# =============================================================================

set -euo pipefail

cd "$(dirname "$0")"

DRY_RUN=0
BUMP=""
MESSAGE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --bump)    BUMP="$2"; shift 2 ;;
    *)         MESSAGE="$1"; shift ;;
  esac
done

if [[ -z "$MESSAGE" ]]; then
  echo "用法: ./publish.sh \"提交说明\" [--bump 版本号] [--dry-run]"
  exit 1
fi

REPO_URL=$(cat REPO_URL 2>/dev/null || echo "")
echo "════════════════════════════════════════════════"
echo " 仓库: ${REPO_URL:-未配置}"
echo " 说明: $MESSAGE"
[[ -n "$BUMP" ]] && echo " 版本: 升到 $BUMP"
[[ $DRY_RUN -eq 1 ]] && echo " 模式: 只演练，不执行"
echo "════════════════════════════════════════════════"
echo

# -----------------------------------------------------------------------------
# 1. 测试（测试不过就不提交）
# -----------------------------------------------------------------------------
if [[ $DRY_RUN -eq 0 ]]; then
  echo "[1/5] 跑测试…"
  python -m unittest test_go_board test_mcts_correctness test_cnn 2>&1 | tail -3
  node parity_test.mjs 2>&1 | tail -2
  node parity_rollout_test.mjs 2>&1 | tail -2
  # JSON 合法性：Infinity / NaN 会让浏览器 JSON.parse 失败，
  # 页面上所有图表静默消失但 HTTP 仍是 200。必须拦在发布之前。
  python verify_json.py

  # 浏览器端到端：起个临时静态服务器，点一次棋盘、查一次画布，跑完就关
  if [[ -d node_modules/playwright ]]; then
    echo "    浏览器端到端…"
    PORT=8766
    python -m http.server "$PORT" --bind 127.0.0.1 --directory site >/dev/null 2>&1 &
    SRV_PID=$!
    # 无论从哪一步退出，都要把临时服务器收掉
    trap 'kill $SRV_PID 2>/dev/null || true' EXIT
    sleep 1.5
    SITE_URL="http://127.0.0.1:$PORT/index.html" node e2e_test.mjs 2>&1 | tail -4
    kill $SRV_PID 2>/dev/null || true
    trap - EXIT
  fi
  echo "    测试通过"
  echo
fi

# -----------------------------------------------------------------------------
# 2. 构建（把实验数据内联进 HTML）
# -----------------------------------------------------------------------------
if [[ $DRY_RUN -eq 0 ]]; then
  echo "[2/5] 构建网站…"
  if [[ -n "$BUMP" ]]; then
    python build_site.py --bump "$BUMP" | tail -3
  else
    python build_site.py | tail -3
  fi
  echo
fi

# -----------------------------------------------------------------------------
# 3. 看会提交什么
# -----------------------------------------------------------------------------
echo "[3/5] 待提交的内容："
git add -A
git status --short
echo

if [[ $DRY_RUN -eq 1 ]]; then
  echo "（演练模式，到此为止）"
  exit 0
fi

# -----------------------------------------------------------------------------
# 4. 提交
# -----------------------------------------------------------------------------
echo "[4/5] 提交…"
git commit -m "$MESSAGE"
echo

# -----------------------------------------------------------------------------
# 5. 推送
# -----------------------------------------------------------------------------
echo "[5/5] 推送到远程…"
if git remote get-url origin >/dev/null 2>&1; then
  echo "    远程: $(git remote get-url origin)"
else
  echo "    关联远程仓库 ${REPO_URL}.git"
  git remote add origin "${REPO_URL}.git"
fi

# -u 建立上游跟踪关系，以后直接 git push 就行
#
# 代理说明：不同网络环境下能不能直连 github 不一样，所以做成自动降级：
#   1. 先试系统代理（默认 127.0.0.1:7897，Clash 类工具）
#   2. 代理不通就直连；直连时某些网络下证书吊销检查会失败，
#      用 GIT_SSL_NO_VERIFY=1 绕过去
# 换环境时可以把 GIT_PROXY 设为空串强制直连。
PROXY="${GIT_PROXY:-http://127.0.0.1:7897}"

if [[ -n "$PROXY" ]] && git -c http.proxy="$PROXY" -c https.proxy="$PROXY" \
     ls-remote origin HEAD >/dev/null 2>&1; then
  echo "    走代理 $PROXY"
  git -c http.proxy="$PROXY" -c https.proxy="$PROXY" push -u origin main
else
  echo "    代理不可用，改走直连"
  if ! GIT_SSL_NO_VERIFY=1 git -c http.proxy= -c https.proxy= push -u origin main; then
    echo
    echo "    ⚠️ 直连 push 被拒。GitHub 偶尔会只限流 git-receive-pack，"
    echo "       而 API 读写不受影响 —— 备选方案是走 REST API 推送："
    echo
    echo "         python push_via_api.py --message \"$MESSAGE\""
    echo "         git fetch origin main && git reset --hard origin/main"
    echo
    exit 1
  fi
fi

echo
echo "════════════════════════════════════════════════"
echo " 完成。"
echo
echo " 网站地址（GitHub Pages）："
echo "   ${REPO_URL}"
echo "   （若已开启 Pages，通常是 ${REPO_URL%%/*}/${REPO_URL##*/}）"
echo
echo " 验证部署是否生效："
echo "   curl -I ${REPO_URL}/index.html"
echo "════════════════════════════════════════════════"
