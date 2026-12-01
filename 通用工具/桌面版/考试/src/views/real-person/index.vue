<script setup lang="ts">
// 壳子自己的（不是照搬的）：「真人库」——团队里真人的脸部参考照片，生人物资产时挑来当参考（2026-11-27）。
// 在「我的团队」那一排里，和「我的团队」「账号管理」一样宽。照片存在服务器的库里，经壳子登录后才拿得到。
// 谁能做什么看后台给的那一档（管理员 / 能上传 / 只能用 / 看不到）；权限小窗只有管理员有。
import { computed, onActivated, onMounted, reactive, ref } from "vue";
import type { RealPersonAngle, RealPersonLevel } from "@/api/realPerson";
import RealPhoto from "@/features/realPerson/components/RealPhoto.vue";
import { photoUrl } from "@/features/realPerson/realPersonImage";
import {
  ANGLES,
  LEVEL_HINT,
  PHOTOS_PER_PERSON,
  coverOf,
  photoSummary,
  sizeText,
  sortedPhotos
} from "@/features/realPerson/realPersonModel";
import { useRealPerson } from "@/features/realPerson/useRealPerson";
import { avatarText } from "@/utils/avatar";
import "../exam/exam-shared.css";

defineOptions({ name: "RealPersonLibrary" });

const {
  library,
  loadState,
  loadError,
  saving,
  query,
  personForm,
  openId,
  uploadAngle,
  uploading,
  grants,
  level,
  canUpload,
  canManage,
  people,
  shown,
  current,
  load,
  openCreate,
  openEdit,
  savePerson,
  removePerson,
  openDetail,
  uploadFiles,
  changeAngle,
  removePhoto,
  openGrants,
  saveGrant
} = useRealPerson();

let loaded = false;
onMounted(() => {
  loaded = true;
  load();
});
// 切走再切回来：读新的（别人可能刚加了人）
onActivated(() => {
  if (loaded && loadState.value !== "loading") load();
});

const summary = computed(() => {
  if (!library.value) return "团队里真人的脸部照片，生人物图时挑来当参考";
  if (level.value === "看不到") return "你现在看不到真人库";
  return `${people.value.length} 个人。我是「${level.value}」：${LEVEL_HINT[level.value]}`;
});

const fileInput = ref<HTMLInputElement | null>(null);
function pickFiles() {
  if (!uploading.total) fileInput.value?.click();
}
function filesChosen(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (current.value && files.length) uploadFiles(current.value, files);
}

/** 看大图：拿原图 */
const viewer = reactive({ url: "", loading: false });
async function viewPhoto(id: string) {
  viewer.loading = true;
  try {
    viewer.url = await photoUrl(id, false);
  } catch {
    viewer.url = "";
  } finally {
    viewer.loading = false;
  }
}

const detailVisible = computed({
  get: () => !!current.value,
  set: open => {
    if (!open) openId.value = "";
  }
});

const setAngle = (photoId: string, angle: RealPersonAngle) => {
  const person = current.value;
  const photo = person?.photos.find(item => item.id === photoId);
  if (person && photo) changeAngle(person, photo, angle);
};
const levelOptions: RealPersonLevel[] = ["管理员", "能上传", "只能用", "看不到"];
const dateText = (value: string | null) => (value ? value.slice(0, 10) : "");
</script>

<template>
  <div class="exam-page desk-panel rp-page">
    <section class="exam-sheet team-sheet">
      <header class="exam-sheet-head">
        <div>
          <h1 class="exam-title">真人库</h1>
          <div class="exam-subtitle">{{ summary }}</div>
        </div>
        <div class="team-head-actions">
          <el-input
            v-if="people.length > 6"
            v-model="query"
            class="rp-search"
            size="small"
            clearable
            placeholder="搜名字、说明"
          />
          <button class="exam-link" type="button" :disabled="loadState === 'loading'" @click="load">
            刷新
          </button>
          <button
            v-if="canManage"
            class="exam-btn is-ghost"
            type="button"
            data-do="open-grants"
            @click="openGrants"
          >
            权限
          </button>
          <button
            v-if="canUpload"
            class="exam-btn is-primary"
            type="button"
            data-do="new-person"
            @click="openCreate"
          >
            加一个人
          </button>
        </div>
      </header>

      <div v-if="!library && loadState === 'error'" class="exam-error">
        <div class="lead">没读出来</div>
        <div class="hint">{{ loadError }}</div>
        <button class="exam-btn is-ghost is-small" type="button" @click="load">再试一次</button>
      </div>
      <div v-else-if="!library" class="team-loading">
        <div v-for="n in 4" :key="n" class="exam-skeleton" />
      </div>

      <template v-else>
        <p v-if="level === '看不到'" class="team-tip">
          你没有真人库的权限。要用的话，请团队负责人或真人库管理员在「权限」里给你开。
        </p>
        <p v-else-if="people.length === 0" class="team-tip">
          真人库还是空的。{{
            canUpload
              ? "点右上角「加一个人」：填名字、勾上「本人同意」，再传正脸、侧脸、全身照。"
              : "等有「能上传」权限的同事放人进来。"
          }}
        </p>
        <p v-else-if="shown.length === 0" class="team-tip">没有名字、说明里带「{{ query }}」的人。</p>

        <ul v-if="shown.length" class="rp-grid">
          <li v-for="person in shown" :key="person.id">
            <button class="rp-card" type="button" data-do="open-person" @click="openDetail(person)">
              <span class="rp-cover">
                <RealPhoto v-if="coverOf(person)" :id="coverOf(person)!.id" :alt="person.name" />
                <span v-else class="rp-cover-empty">
                  <span class="desk-avatar">{{ avatarText(person.name) }}</span>
                  <small>还没有照片</small>
                </span>
              </span>
              <span class="rp-card-text">
                <strong>{{ person.name }}</strong>
                <span class="rp-card-note">{{ person.note || "没写说明" }}</span>
                <small>{{ photoSummary(person.photos) }}</small>
              </span>
            </button>
          </li>
        </ul>

        <p v-if="people.length" class="rp-foot">
          生人物图时用：流水线「资产」里点开一个人物，按「用真人脸」挑这里的人，照片会放进项目、当参考图。
        </p>
      </template>
    </section>

    <!-- 一个人的照片 -->
    <el-dialog
      v-model="detailVisible"
      :title="current ? current.name : ''"
      width="880px"
      class="desk-dialog rp-detail"
    >
      <template v-if="current">
        <div class="rp-detail-head">
          <div class="rp-detail-info">
            <p>{{ current.note || "没写说明" }}</p>
            <p class="rp-consent">
              <span class="exam-stamp is-vermilion">本人同意</span>
              {{ current.consentNote || "没写怎么同意的" }}
            </p>
            <small>
              {{ current.createdBy }} 在 {{ dateText(current.createdAt) }} 放进来
              <template v-if="current.updatedBy">，{{ current.updatedBy }} 在 {{ dateText(current.updatedAt) }} 改过</template>
            </small>
          </div>
          <div class="rp-detail-actions">
            <button v-if="canUpload" class="exam-btn is-ghost is-small" type="button" data-do="edit-person" @click="openEdit(current)">
              改资料
            </button>
            <button
              v-if="canManage"
              class="exam-link is-danger"
              type="button"
              data-do="delete-person"
              :disabled="saving"
              @click="removePerson(current)"
            >
              删掉这个人
            </button>
          </div>
        </div>

        <div v-if="canUpload" class="rp-upload">
          <span>这次传的是</span>
          <el-select v-model="uploadAngle" size="small" class="rp-angle" :teleported="false">
            <el-option v-for="angle in ANGLES" :key="angle" :label="angle" :value="angle" />
          </el-select>
          <button
            class="exam-btn is-primary is-small"
            type="button"
            data-do="upload-photos"
            :disabled="!!uploading.total || current.photos.length >= PHOTOS_PER_PERSON"
            @click="pickFiles"
          >
            {{ uploading.total ? `正在传 ${uploading.done + 1}/${uploading.total}…` : "传照片" }}
          </button>
          <input
            ref="fileInput"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            hidden
            @change="filesChosen"
          />
          <small>正脸、侧脸、全身各一两张最好：光线匀，不戴墨镜，头发别挡脸。一人最多 {{ PHOTOS_PER_PERSON }} 张。</small>
        </div>

        <p v-if="!current.photos.length" class="team-tip">还没有照片。</p>
        <ul v-else class="rp-photos">
          <li v-for="photo in sortedPhotos(current.photos)" :key="photo.id" class="rp-photo-card">
            <button class="rp-photo-img" type="button" title="点开看大图" @click="viewPhoto(photo.id)">
              <RealPhoto :id="photo.id" :alt="`${current.name} ${photo.angle}`" />
            </button>
            <div class="rp-photo-meta">
              <el-select
                v-if="photo.canEdit"
                :model-value="photo.angle"
                size="small"
                class="rp-angle"
                :teleported="false"
                @update:model-value="(value: RealPersonAngle) => setAngle(photo.id, value)"
              >
                <el-option v-for="angle in ANGLES" :key="angle" :label="angle" :value="angle" />
              </el-select>
              <span v-else class="exam-stamp">{{ photo.angle }}</span>
              <button
                v-if="photo.canEdit"
                class="exam-link is-danger"
                type="button"
                data-do="delete-photo"
                @click="removePhoto(current, photo)"
              >
                删
              </button>
            </div>
            <small>{{ photo.width && photo.height ? `${photo.width}×${photo.height}，` : "" }}{{ sizeText(photo.bytes) }} · {{ photo.uploadedBy }}</small>
          </li>
        </ul>
      </template>
    </el-dialog>

    <el-image-viewer v-if="viewer.url" :url-list="[viewer.url]" hide-on-click-modal @close="viewer.url = ''" />

    <!-- 加人、改资料 -->
    <el-dialog
      v-model="personForm.visible"
      :title="personForm.id ? '改资料' : '加一个人'"
      width="480px"
      class="desk-dialog"
    >
      <el-form label-position="top" @submit.prevent="savePerson">
        <el-form-item label="名字">
          <el-input v-model="personForm.name" name="rp-name" maxlength="40" show-word-limit placeholder="例如：童大圣（同名的加上岗位区分）" />
        </el-form-item>
        <el-form-item label="说明（可以不写）">
          <el-input
            v-model="personForm.note"
            name="rp-note"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="例如：店长，三十五岁，常演老板"
          />
        </el-form-item>
        <el-form-item>
          <el-checkbox v-model="personForm.consent" name="rp-consent">
            本人同意把他的脸用在我们的片子里
          </el-checkbox>
        </el-form-item>
        <el-form-item label="怎么同意的（可以不写）">
          <el-input
            v-model="personForm.consentNote"
            name="rp-consent-note"
            maxlength="200"
            show-word-limit
            placeholder="例如：11-27 微信确认，只用于店里宣传"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="personForm.visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!personForm.consent" data-do="save-person" @click="savePerson">
          {{ personForm.id ? "保存" : "放进真人库" }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 权限：只有管理员有 -->
    <el-dialog v-model="grants.visible" title="真人库权限" width="560px" class="desk-dialog">
      <p class="rp-grant-tip">
        每人一档：管理员能加人、删人、分权限；能上传能加人、传照片；只能用能看、能挑来当参考；看不到就什么都看不到。没单独设过的人按「{{ grants.data?.defaultLevel || "只能用" }}」。团队负责人永远是管理员。
      </p>
      <div v-if="grants.loading" class="team-loading"><div v-for="n in 3" :key="n" class="exam-skeleton" /></div>
      <div v-else-if="grants.error" class="exam-error">
        <div class="hint">{{ grants.error }}</div>
        <button class="exam-btn is-ghost is-small" type="button" @click="openGrants">再试一次</button>
      </div>
      <ul v-else-if="grants.data" class="rp-grants">
        <li v-for="member in grants.data.members" :key="member.username" :class="{ muted: member.disabled }">
          <span class="desk-avatar" :class="{ owner: member.isOwner }">{{ avatarText(member.displayName) }}</span>
          <span class="rp-grant-name">
            <strong :title="member.username">{{ member.displayName }}</strong>
            <span v-if="member.isOwner" class="exam-stamp is-vermilion">负责人</span>
            <span v-if="member.username === library?.currentUsername" class="exam-stamp">我</span>
            <span v-if="member.disabled" class="exam-stamp">已停用</span>
          </span>
          <el-select
            :model-value="member.level"
            size="small"
            class="rp-level"
            :teleported="false"
            :disabled="member.isOwner || member.username === library?.currentUsername || grants.busy === member.username"
            @update:model-value="(value: RealPersonLevel) => saveGrant(member, value)"
          >
            <el-option v-for="item in levelOptions" :key="item" :label="item" :value="item" />
          </el-select>
          <small class="rp-grant-default">{{ member.isOwner ? "改不了" : member.custom ? "" : "（默认）" }}</small>
        </li>
      </ul>
      <template #footer>
        <el-button type="primary" @click="grants.visible = false">好了</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped src="./index.css"></style>
