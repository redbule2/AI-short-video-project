// 这里新写的（2026-12-04）：实战综合题写提示词时打 @ 弹素材（和即梦一样）——
// 在哪个框里打 @，就在光标下面弹一列素材（题目给的 + 自己挂的，带缩略图），接着打字能筛，
// ↑↓ 选、回车或 Tab 插入、Esc 关；点一下也行。中文输入法打的「＠」也认，拼字没打完不弹。
// 只管弹和插，素材从哪来、编号怎么数在 comprehensive.ts（materialEntries、mentionAt、filterMentions）。
import { computed, nextTick, reactive, type Ref } from "vue";
import {
  filterMentions,
  insertMention,
  isWholeLabel,
  mentionAt,
  type MaterialEntry
} from "./comprehensive";

/** 弹出来那一列的宽（和 comprehensive.css 的 .cz-mention 一样），贴右边时往左收。 */
const MenuWidth = 320;

/** 照着算光标位置时要抄过去的样式（字体、字号、行高、内边距、边框、换行）。 */
const MirrorStyles = [
  "box-sizing",
  "width",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-style",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font-style",
  "font-variant",
  "font-weight",
  "font-stretch",
  "font-size",
  "line-height",
  "font-family",
  "text-align",
  "text-transform",
  "text-indent",
  "letter-spacing",
  "word-spacing",
  "tab-size",
  "word-break"
];

/** 光标（第 position 个字前面）在框里的位置：离框左上角多远、一行多高。用一个看不见的同样大小的 div 量。 */
function caretOffset(el: HTMLTextAreaElement, position: number) {
  const style = window.getComputedStyle(el);
  const mirror = document.createElement("div");
  for (const name of MirrorStyles) mirror.style.setProperty(name, style.getPropertyValue(name));
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.style.height = "auto";
  mirror.style.overflow = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.textContent = el.value.slice(0, position);
  const marker = document.createElement("span");
  marker.textContent = "@";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const lineHeight = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 15) * 1.6;
  const point = {
    left: marker.offsetLeft + borderLeft - el.scrollLeft,
    top: marker.offsetTop + borderTop - el.scrollTop,
    height: lineHeight
  };
  mirror.remove();
  return point;
}

export interface MentionTarget {
  el: HTMLTextAreaElement;
  /** 把框里的字整个换成 value（写回作答）。 */
  apply: (value: string) => void;
}

/**
 * root：弹层摆在它里面（position: relative），跟着页面一起滚；entries：能选的素材；disabled：暂停时不弹。
 * 框上要接：@input、@click/@keyup（挪光标）→ refresh；@keydown → onKeydown；@blur → close；
 * @compositionstart/@compositionend → onComposition。
 */
export function useMentionPicker(options: {
  root: Ref<HTMLElement | null>;
  entries: Ref<MaterialEntry[]>;
  disabled: () => boolean;
}) {
  const state = reactive({ open: false, query: "", index: 0, left: 0, top: 0 });
  const items = computed(() => filterMentions(options.entries.value, state.query));
  let target: MentionTarget | null = null;
  let composing = false;

  function close() {
    state.open = false;
    target = null;
  }

  function place(el: HTMLTextAreaElement, position: number) {
    const box = options.root.value;
    if (!box) return;
    const point = caretOffset(el, position);
    const area = el.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    state.left = Math.max(0, Math.min(area.left - frame.left + point.left, frame.width - MenuWidth));
    state.top = area.top - frame.top + point.top + point.height + 4;
  }

  /** 看光标前面是不是在打 @：是就弹（或跟着筛），不是就关。 */
  function refresh(next: MentionTarget) {
    const { el } = next;
    if (composing || options.disabled()) return close();
    const caret = el.selectionStart ?? 0;
    if (caret !== el.selectionEnd) return close();
    const hit = mentionAt(el.value, caret);
    const entries = options.entries.value;
    if (
      !hit ||
      !entries.length ||
      isWholeLabel(entries, hit.query) ||
      !filterMentions(entries, hit.query).length
    ) {
      return close();
    }
    if (!state.open || hit.query !== state.query) state.index = 0;
    state.query = hit.query;
    target = next;
    place(el, hit.start);
    state.open = true;
  }

  /** 选中一份：把「@打了的字」换成它的编号，光标落在编号后面。 */
  function pick(entry: MaterialEntry | undefined) {
    const current = target;
    close();
    if (!current || !entry) return;
    const { el, apply } = current;
    const caret = el.selectionStart ?? el.value.length;
    const hit = mentionAt(el.value, caret);
    const next = insertMention(el.value, hit ? hit.start : caret, caret, entry.label);
    apply(next.text);
    void nextTick(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  }

  /** 弹着的时候管 ↑↓、回车、Tab、Esc（拼字没打完的不管）；管了回 true。 */
  function onKeydown(event: KeyboardEvent): boolean {
    if (!state.open || event.isComposing || composing) return false;
    const count = items.value.length;
    if (!count) return false;
    switch (event.key) {
      case "ArrowDown":
        state.index = (state.index + 1) % count;
        break;
      case "ArrowUp":
        state.index = (state.index - 1 + count) % count;
        break;
      case "Enter":
      case "Tab":
        pick(items.value[state.index]);
        break;
      case "Escape":
        close();
        break;
      default:
        return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  /** 中文输入法拼字时先不弹，拼完（字上屏）再看。 */
  function onComposition(event: CompositionEvent, next: MentionTarget) {
    composing = event.type === "compositionstart";
    if (!composing) refresh(next);
  }

  return { state, items, refresh, pick, close, onKeydown, onComposition };
}
