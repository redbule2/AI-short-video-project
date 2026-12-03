<script setup lang="ts">
import { computed, ref } from "vue";
import {
  formatAnswerText,
  type ManualGradingQuestionDto,
  type ManualGradingReferenceItemDto
} from "@/api/exam";

/**
 * 当前题的评分标准和答案（参考答案 / 评分标准 / 解析），AI 判过的加 AI 的分数和理由。
 * 2026-12-02 用户裁决：阅卷时就要看得到——首次阅卷、复核都摆，默认展开；
 * 阅卷人收起以后，换题也保持收起（是他自己选的）。
 * 样式类挂在 views/exam/manual-grading/index.css 全局 css。
 */
defineOptions({ name: "ManualGradingReferencePanel" });

const props = defineProps<{
  item: ManualGradingQuestionDto;
  reference: ManualGradingReferenceItemDto | null;
}>();

const open = ref(true);
/** AI 判过这道题（没作答的是系统记 0 分，不算 AI 判的） */
const aiGraded = computed(
  () =>
    props.reference?.aiGradedBy === "AI" && props.reference.aiScore !== null
);
</script>

<template>
  <section v-if="reference" class="mg-reference" :class="{ 'is-open': open }">
    <button
      type="button"
      class="mg-reference-toggle"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="mg-reference-title">评分标准和答案</span>
      <span v-if="aiGraded" class="exam-stamp is-azure">
        AI 判 {{ reference.aiScore }} / {{ item.score }} 分
      </span>
      <span class="mg-reference-caret" aria-hidden="true">
        {{ open ? "收起" : "展开" }}
      </span>
    </button>

    <div v-show="open" class="mg-reference-body">
      <div class="mg-reference-row">
        <span>{{ item.type === "practical" ? "评分标准" : "参考答案" }}</span>
        <p>{{ formatAnswerText(item.type, reference.correctAnswer) }}</p>
      </div>
      <div class="mg-reference-row">
        <span>解析</span>
        <p>{{ reference.analysis || "—" }}</p>
      </div>
      <div v-if="aiGraded" class="mg-reference-row is-ai">
        <span>AI 理由</span>
        <p>{{ reference.aiComment || "（AI 没写理由）" }}</p>
      </div>
    </div>
  </section>
</template>
