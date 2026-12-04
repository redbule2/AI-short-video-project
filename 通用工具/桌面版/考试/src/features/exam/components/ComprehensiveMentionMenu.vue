<script setup lang="ts">
// 这里新写的（2026-12-04）：写提示词时打 @ 弹出来的那一列素材（题目给的、自己挂的），带缩略图和文件名。
// 摆在光标下面；点一下或回车插入编号。按下鼠标不抢框的焦点（不然框一失焦这一列就关了）。
import { nextTick, ref, watch } from "vue";
import type { MaterialEntry } from "@/features/exam/comprehensive";
import "./comprehensive.css";

defineOptions({ name: "ComprehensiveMentionMenu" });

const props = defineProps<{
  items: MaterialEntry[];
  active: number;
  left: number;
  top: number;
}>();
const emit = defineEmits<{ pick: [entry: MaterialEntry]; hover: [index: number] }>();

const list = ref<HTMLElement | null>(null);
const Icon: Record<string, string> = { video: "▶", audio: "♪" };

// ↑↓ 选到看不见的那一项时滚过去
watch(
  () => props.active,
  index => {
    void nextTick(() => {
      list.value?.querySelectorAll<HTMLElement>(".cz-mention-item")[index]?.scrollIntoView({ block: "nearest" });
    });
  }
);
</script>

<template>
  <div
    class="cz-mention"
    :style="{ left: `${left}px`, top: `${top}px` }"
    role="listbox"
    aria-label="选素材"
    @mousedown.prevent
  >
    <ul ref="list" class="cz-mention-list">
      <li
        v-for="(item, index) in items"
        :key="item.label"
        class="cz-mention-item"
        :class="{ 'is-active': index === active }"
        role="option"
        :aria-selected="index === active"
        @mouseenter="emit('hover', index)"
        @click="emit('pick', item)"
      >
        <span class="cz-mention-thumb" :class="`is-${item.kind}`">
          <img v-if="item.kind === 'image'" :src="item.url" alt="" loading="lazy" />
          <template v-else>{{ Icon[item.kind] }}</template>
        </span>
        <span class="cz-mention-label exam-mono">{{ item.label }}</span>
        <span class="cz-mention-name">{{ item.name || (item.mine ? "我的素材" : "题目素材") }}</span>
        <span class="cz-mention-from">{{ item.mine ? "我的" : "题目" }}</span>
      </li>
    </ul>
    <div class="cz-mention-hint">↑↓ 选 · 回车插入 · Esc 关</div>
  </div>
</template>
