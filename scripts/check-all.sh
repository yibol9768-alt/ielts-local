#!/usr/bin/env bash
# 一键质量检查：类型检查、单元测试、样式冲突、泄密/品牌扫描，最后给出汇总。
#
# 用法：
#   ./scripts/check-all.sh [-v] [--skip-typecheck] [--skip-tests] [--skip-css] [--skip-scan]
#
#   -v                 实时输出每一步的完整日志（默认只在失败时打印末尾）
#   --skip-typecheck   跳过 vue-tsc 类型检查
#   --skip-tests       跳过单元测试
#   --skip-css         跳过全局样式冲突检查
#   --skip-scan        跳过泄密/品牌扫描
#
# 全部通过退出码 0；有失败项退出码 1；用法或环境错误退出码 2。
# 依赖：Node.js ≥ 22.12。类型检查需要 frontend/node_modules（先运行 npm ci）；
# 其余检查只用 Node 内置模块。不联网、不启动任何服务、不改动工作区。
set -u

REPO_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd) || exit 2
cd "$REPO_DIR" || exit 2

VERBOSE=0
RUN_TYPECHECK=1
RUN_TESTS=1
RUN_CSS=1
RUN_SCAN=1

usage() {
  sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    -v|--verbose) VERBOSE=1 ;;
    --skip-typecheck) RUN_TYPECHECK=0 ;;
    --skip-tests) RUN_TESTS=0 ;;
    --skip-css) RUN_CSS=0 ;;
    --skip-scan) RUN_SCAN=0 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1（--help 查看用法）" >&2; exit 2 ;;
  esac
  shift
done

NODE=$(command -v node || true)
if [ -z "$NODE" ]; then
  echo "找不到 node。请安装 Node.js 22.12 或以上版本。" >&2
  exit 2
fi
if ! "$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)'; then
  echo "Node 版本过低：$("$NODE" -v)，需要 22.12 或以上。" >&2
  exit 2
fi

LOG_DIR=$(mktemp -d "${TMPDIR:-/tmp}/jfxz-check.XXXXXX") || exit 2
KEEP_LOGS=0
cleanup() {
  if [ "$KEEP_LOGS" = 1 ]; then
    printf '\n完整日志：%s\n' "$LOG_DIR"
  else
    rm -rf "$LOG_DIR"
  fi
}
trap cleanup EXIT

TOTAL=0
FAILED=0
SKIPPED=0

now_ms() { "$NODE" -e 'process.stdout.write(String(Date.now()))'; }

fmt_ms() {
  local ms=$1
  if [ "$ms" -lt 1000 ]; then printf '%sms' "$ms"
  elif [ "$ms" -lt 60000 ]; then printf '%ss' $((ms / 1000))
  else printf '%dm%02ds' $((ms / 60000)) $(((ms % 60000) / 1000))
  fi
}

begin_step() {
  STEP_NAME=$1
  STEP_TITLE=$2
  STEP_LOG="$LOG_DIR/$3.log"
  STEP_START=$(now_ms)
  : >"$STEP_LOG"
  printf '\n▸ %s\n' "$STEP_TITLE"
}

run_cmd() {
  if [ "$VERBOSE" = 1 ]; then
    "$@" 2>&1 | tee -a "$STEP_LOG"
    return "${PIPESTATUS[0]}"
  fi
  "$@" >>"$STEP_LOG" 2>&1
}

finish_step() {
  local code=$1 detail=$2 fail_detail=${3:-$2} ms
  ms=$(( $(now_ms) - STEP_START ))
  TOTAL=$((TOTAL + 1))
  if [ "$code" -eq 0 ]; then
    printf '  ✓ %s — %s（%s）\n' "$STEP_NAME" "$detail" "$(fmt_ms "$ms")"
    return 0
  fi
  FAILED=$((FAILED + 1))
  printf '  ✗ %s — %s（%s）\n' "$STEP_NAME" "$fail_detail" "$(fmt_ms "$ms")"
  if [ -s "$STEP_LOG" ]; then
    printf '    最近输出：\n'
    tail -n 30 "$STEP_LOG" | sed 's/^/      /'
  fi
}

skip_step() {
  TOTAL=$((TOTAL + 1))
  SKIPPED=$((SKIPPED + 1))
  printf '  – %s — 跳过：%s\n' "$1" "$2"
}

printf '雅思训练 · 一键质量检查\n'
printf '仓库：%s\nNode：%s\n' "$REPO_DIR" "$("$NODE" -v)"

# ---------------------------------------------------------------- 1 类型检查
if [ "$RUN_TYPECHECK" = 1 ]; then
  begin_step "类型检查" "类型检查：frontend/src（vue-tsc --noEmit）" typecheck
  if [ ! -x frontend/node_modules/.bin/vue-tsc ]; then
    finish_step 1 "" "未安装前端依赖（先在 frontend/ 运行 npm ci）"
  else
    ( cd frontend && run_cmd ./node_modules/.bin/vue-tsc --noEmit )
    finish_step $? "0 个类型错误" "存在类型错误"
  fi
fi

# ---------------------------------------------------------------- 2 单元测试
if [ "$RUN_TESTS" = 1 ]; then
  begin_step "单元测试" "单元测试：node --test（scripts/test，补丁引擎与题包格式）" unittest
  shopt -s nullglob
  TEST_FILES=(scripts/test/*.test.mjs)
  shopt -u nullglob
  if [ "${#TEST_FILES[@]}" -eq 0 ]; then
    skip_step "单元测试" "scripts/test 下没有 *.test.mjs"
  else
    run_cmd "$NODE" --test "${TEST_FILES[@]}"
    code=$?
    passed=$(sed -n 's/^ℹ pass \([0-9][0-9]*\)$/\1/p' "$STEP_LOG" | tail -n 1)
    failed=$(sed -n 's/^ℹ fail \([0-9][0-9]*\)$/\1/p' "$STEP_LOG" | tail -n 1)
    finish_step "$code" "${passed:-?} 项通过" "${failed:-?} 项失败（共 ${#TEST_FILES[@]} 个测试文件）"
  fi

  # 前端单测（vitest）：公开仓库目前没带依赖与测试文件，装了才跑。
  if [ -x frontend/node_modules/.bin/vitest ] && [ -n "$(find frontend/src -name '*.test.ts' -print -quit 2>/dev/null)" ]; then
    begin_step "前端单元测试" "前端单元测试：vitest run src" vitest
    ( cd frontend && run_cmd ./node_modules/.bin/vitest run src )
    finish_step $? "全部通过" "存在失败的用例"
  else
    skip_step "前端单元测试" "公开仓库未包含 vitest 与 *.test.ts（前端用例在私有工程里跑）"
  fi
fi

# ---------------------------------------------------------------- 3 样式冲突
if [ "$RUN_CSS" = 1 ]; then
  begin_step "样式冲突" "样式冲突：frontend/src 里非 scoped 的同名类" css
  if [ ! -d frontend/src ]; then
    skip_step "样式冲突" "没有 frontend/src 目录"
  else
    run_cmd "$NODE" scripts/css-collisions.mjs
    code=$?
    scanned=$(sed -n '1s/^扫描 \([0-9][0-9]*\) 个文件.*/\1/p' "$STEP_LOG")
    conflicts=$(sed -n 's/^冲突：\([0-9][0-9]*\) 个类名$/\1/p' "$STEP_LOG" | tail -n 1)
    if [ "$code" -eq 0 ]; then
      if [ "${scanned:-0}" = "0" ]; then
        finish_step 1 "" "没有找到可检查的 CSS/Vue 文件（frontend/src 是空的？）"
      else
        finish_step 0 "${scanned} 个文件，0 处冲突"
      fi
    else
      finish_step "$code" "" "${conflicts:-?} 个类名冲突"
      printf '    修复思路：给其中一个文件的类加前缀，或用父级类限定作用范围；判定口径见 docs/DEVELOPING.md。\n'
    fi
  fi
fi

# ---------------------------------------------------------------- 4 泄密/品牌扫描
if [ "$RUN_SCAN" = 1 ]; then
  begin_step "泄密/品牌扫描" "泄密/品牌扫描：git 跟踪文件（词表 scripts/scan-rules.json）" scan
  run_cmd "$NODE" scripts/scan-content.mjs
  code=$?
  files=$(sed -n 's/^  范围：.*，\([0-9][0-9]*\) 个文件$/\1/p' "$STEP_LOG")
  hits=$(sed -n 's/^命中 \([0-9][0-9]*\) 处.*/\1/p' "$STEP_LOG" | tail -n 1)
  if [ "$code" -eq 0 ]; then
    finish_step 0 "${files:-?} 个文件，0 处命中"
  else
    finish_step "$code" "" "${hits:-?} 处命中"
    printf '    修复思路：删掉命中内容，或确认误报后在 scripts/scan-rules.json 里收窄规则。\n'
  fi
fi

# ---------------------------------------------------------------- 汇总
passed=$((TOTAL - FAILED - SKIPPED))
printf '\n────────────────────────────────────────\n'
if [ "$FAILED" -eq 0 ]; then
  printf '结果：全部通过（%d 项通过，%d 项跳过）\n' "$passed" "$SKIPPED"
else
  printf '结果：%d 项通过，%d 项失败，%d 项跳过\n' "$passed" "$FAILED" "$SKIPPED"
  KEEP_LOGS=1
fi

[ "$FAILED" -eq 0 ] || exit 1
exit 0
