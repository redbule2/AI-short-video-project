<script setup lang="ts">
// 壳子自己的（不是照搬的）：挑真人（2026-11-27）。流水线「资产」里点开一个人物，按「用真人脸」开的小窗就是这一页。
// 挑一个人、勾几张照片（默认正脸、侧脸、全身各一张，最多 3 张），点「用这几张」：
// 经壳子拿回原图，交给开它的流水线那一页（postMessage，只认同一个本机服务），流水线把照片放进项目、当参考图，这一页自己关掉。
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute } from "vue-router";
import {
  getRealPersonImage,
  getRealPersonLibrary,
  type RealPerson,
  type RealPersonLibrary
} from "@/api/realPerson";
import RealPhoto from "@/features/realPerson/components/RealPhoto.vue";
import {
  PICK_MAX,
  coverOf,
  defaultPick,
  matchesPerson,
  photoSummary,
  sortedPhotos
} from "@/features/realPerson/realPersonModel";
import { realPersonError } from "@/features/realPerson/useRealPerson";
import { avatarText } from "@/utils/avatar";
import "../../exam/exam-shared.css";

defineOptions({ name: "RealPersonPick" });

const route = useRoute();
/** 给哪个人物挑（流水线传过来的名字，只用来写标题） */
const forName = computed(() => String(route.query.for ?? "").slice(0, 40));
const opener = (window.opener ?? null) as Window | null;

const library = ref<RealPersonLibrary | null>(null);
const loadError = ref("");
const query = ref("");
const chosenId = ref("");
const picked = ref<string[]>([]);
const sending = reactive({ busy: false, done: 0, error: "" });

const people = computed(() => (library.value?.people ?? []).filter(person => person.photos.length > 0));
const shown = computed(() => people.value.filter(person => matchesPerson(person, query.value)));
const chosen = computed(() => people.value.find(person => person.id === chosenId.value) ?? null);

onMounted(async () => {
  try {
    library.value = await getRealPersonLibrary();
  } catch (error) {
    loadError.value = realPersonError(error);
  }
});

function choose(person: RealPerson) {
  chosenId.value = person.id;
  picked.value = defaultPick(person.photos);
  sending.error = "";
}

function toggle(photoId: string) {
  const at = picked.value.indexOf(photoId);
  if (at >= 0) picked.value.splice(at, 1);
  else if (picked.value.length < PICK_MAX) picked.value.push(photoId);
}

/** 拿原图（一张一张拿），交给流水线那一页 */
async function send() {
  const person = chosen.value;
  if (!person || !picked.value.length || sending.busy) return;
  if (!opener || opener.closed) {
    sending.error = "流水线那一页关掉了：回到流水线，再点一次「用真人脸」。";
    return;
  }
  sending.busy = true;
  sending.done = 0;
  sending.error = "";
  try {
    const photos = [];
    for (const photo of sortedPhotos(person.photos).filter(item => picked.value.includes(item.id))) {
      const data = await getRealPersonImage(photo.id, false);
      const bytes = data.bytes.buffer.slice(data.bytes.byteOffset, data.bytes.byteOffset + data.bytes.byteLength);
      photos.push({ id: photo.id, angle: photo.angle, format: photo.format, type: data.type, bytes });
      sending.done += 1;
    }
    opener.postMessage(
      { type: "real-person-picked", for: forName.value, person: { id: person.id, name: person.name }, photos },
      location.origin
    );
    window.close();
  } catch (error) {
    sending.error = `照片没拿到：${realPersonError(error)}`;
  } finally {
    sending.busy = false;
  }
}
</script>

<template>
  <div class="exam-page desk-panel rp-pick">
    <section class="exam-sheet team-sheet">
      <header class="exam-sheet-head">
        <div>
          <h1 class="exam-title">{{ forName ? `给「${forName}」挑一张真人的脸` : "挑一个真人" }}</h1>
          <div class="exam-subtitle">
            挑好点「用这几张」：照片会放进这个项目的「人物和道具」，当这个人物的参考图，AI 照着写出图提示词。
          </div>
        </div>
        <el-input v-if="people.length > 6" v-model="query" class="rp-search" size="small" clearable placeholder="搜名字、说明" />
      </header>

      <p v-if="!opener" class="team-tip">这一页要从流水线里打开：在「资产」里点开一个人物，按「用真人脸」。</p>
      <div v-else-if="loadError" class="exam-error">
        <div class="lead">没读出来</div>
        <div class="hint">{{ loadError }}</div>
      </div>
      <div v-else-if="!library" class="team-loading"><div v-for="n in 3" :key="n" class="exam-skeleton" /></div>
      <p v-else-if="library.level === '看不到'" class="team-tip">
        你没有真人库的权限。要用的话，请团队负责人或真人库管理员在「我的团队 → 真人库 → 权限」里给你开。
      </p>
      <p v-else-if="!people.length" class="team-tip">真人库里还没有带照片的人。先到「我的团队 → 真人库」放人、传照片。</p>

      <div v-else class="rp-pick-body">
        <ul class="rp-pick-people">
          <li v-for="person in shown" :key="person.id">
            <button
              class="rp-pick-person"
              :class="{ on: person.id === chosenId }"
              type="button"
              data-do="choose-person"
              @click="choose(person)"
            >
              <span class="rp-pick-face">
                <RealPhoto v-if="coverOf(person)" :id="coverOf(person)!.id" :alt="person.name" />
                <span v-else class="desk-avatar">{{ avatarText(person.name) }}</span>
              </span>
              <span class="rp-pick-text">
                <strong>{{ person.name }}</strong>
                <small>{{ person.note || photoSummary(person.photos) }}</small>
              </span>
            </button>
          </li>
        </ul>

        <section class="rp-pick-photos">
          <p v-if="!chosen" class="team-tip">左边点一个人。</p>
          <template v-else>
            <p class="rp-pick-hint">
              勾要用的照片（最多 {{ PICK_MAX }} 张，正脸最要紧）：已勾 {{ picked.length }} 张。
            </p>
            <ul class="rp-pick-grid">
              <li v-for="photo in sortedPhotos(chosen.photos)" :key="photo.id">
                <button
                  class="rp-pick-photo"
                  :class="{ on: picked.includes(photo.id) }"
                  type="button"
                  :disabled="!picked.includes(photo.id) && picked.length >= PICK_MAX"
                  @click="toggle(photo.id)"
                >
                  <RealPhoto :id="photo.id" :alt="`${chosen.name} ${photo.angle}`" />
                  <span class="rp-pick-tag">{{ picked.includes(photo.id) ? "✓ " : "" }}{{ photo.angle }}</span>
                </button>
              </li>
            </ul>
            <div class="rp-pick-foot">
              <span v-if="sending.error" class="rp-pick-error">{{ sending.error }}</span>
              <button
                class="exam-btn is-primary"
                type="button"
                data-do="use-photos"
                :disabled="!picked.length || sending.busy"
                @click="send"
              >
                {{ sending.busy ? `在拿照片 ${sending.done}/${picked.length}…` : `用这 ${picked.length} 张` }}
              </button>
            </div>
          </template>
        </section>
      </div>
    </section>
  </div>
</template>

<style scoped>
.rp-search {
  width: 180px;
}

.rp-pick-body {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 20px;
  min-height: 420px;
}

.rp-pick-people {
  max-height: 70vh;
  padding: 0 4px 0 0;
  margin: 0;
  overflow: auto;
  list-style: none;
}

.rp-pick-person {
  display: grid;
  grid-template-columns: 48px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 6px 8px;
  margin-bottom: 6px;
  text-align: left;
  cursor: pointer;
  background: var(--white);
  border: 1px solid var(--line);
  border-radius: 8px;
}

.rp-pick-person.on {
  border-color: var(--dai);
  box-shadow: 0 0 0 1px var(--dai);
}

.rp-pick-face {
  display: block;
  width: 48px;
  height: 60px;
  overflow: hidden;
  border-radius: 4px;
}

.rp-pick-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.rp-pick-text strong,
.rp-pick-text small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rp-pick-text strong {
  color: var(--ink);
}

.rp-pick-text small,
.rp-pick-hint {
  font-size: 12px;
  color: var(--graphite);
}

.rp-pick-hint {
  margin: 0 0 10px;
}

.rp-pick-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
  padding: 2px;
  margin: 0;
  list-style: none;
}

.rp-pick-photo {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  padding: 0;
  overflow: hidden;
  cursor: pointer;
  background: none;
  border: 2px solid var(--line);
  border-radius: 6px;
}

.rp-pick-photo.on {
  border-color: var(--dai);
}

.rp-pick-photo:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.rp-pick-tag {
  position: absolute;
  bottom: 6px;
  left: 6px;
  padding: 1px 8px;
  font-size: 12px;
  color: var(--ink);
  background: color-mix(in srgb, var(--white) 88%, transparent);
  border-radius: 10px;
}

.rp-pick-photo.on .rp-pick-tag {
  color: var(--on-dai);
  background: var(--dai);
}

.rp-pick-foot {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: flex-end;
  margin-top: 16px;
}

.rp-pick-error {
  font-size: 13px;
  color: var(--zhu);
}
</style>
