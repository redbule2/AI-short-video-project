// 壳子自己的（不是照搬的）：「真人库」这一页的数据和动作（2026-11-27）。
// 问服务器的次数：进页面读 1 次总览（只有照片的小信息）；卡片上的缩略图看到哪张拿哪张，拿过的不再拿；
// 每加人、改资料、传一张照片（照片 1 次 + 缩略图 1 次）、删一回发写，写完照服务器回的就地改，不再重读整份。
// 权限小窗打开时读 1 次团队名单，改一个人的档发 1 次。
import { computed, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { getCollaborationErrorMessage } from "@/api/collaboration";
import {
  createRealPerson,
  deleteRealPerson,
  deleteRealPersonPhoto,
  getRealPersonGrants,
  getRealPersonLibrary,
  saveRealPersonGrant,
  updateRealPerson,
  updateRealPersonPhoto,
  uploadRealPersonPhoto,
  uploadRealPersonThumb,
  type RealPerson,
  type RealPersonAngle,
  type RealPersonGrantMember,
  type RealPersonGrants,
  type RealPersonLevel,
  type RealPersonLibrary,
  type RealPersonPhoto
} from "@/api/realPerson";
import { forgetPhoto, preparePhoto } from "./realPersonImage";
import { PHOTOS_PER_PERSON, matchesPerson, nextAngle } from "./realPersonModel";

/** 软件比后台新的时候（后台还没升级），接口还没有：说人话，别摆状态码 */
export function realPersonError(error: unknown) {
  const status = (error as { response?: { status?: number } })?.response?.status;
  return status === 404
    ? "服务器上还没有「真人库」这个功能，要等后台升级。"
    : getCollaborationErrorMessage(error);
}

export function useRealPerson() {
  const library = ref<RealPersonLibrary | null>(null);
  const loadState = ref<"loading" | "ready" | "error">("loading");
  const loadError = ref("");
  const saving = ref(false);
  const query = ref("");

  /** 加人、改资料的小窗：id 空着是加人 */
  const personForm = reactive({
    visible: false,
    id: "",
    name: "",
    note: "",
    consent: false,
    consentNote: ""
  });
  /** 一个人的照片那个大窗：开着的是谁 */
  const openId = ref("");
  const uploadAngle = ref<RealPersonAngle>("正脸");
  const uploading = reactive({ done: 0, total: 0 });
  /** 权限小窗 */
  const grants = reactive({
    visible: false,
    loading: false,
    error: "",
    data: null as RealPersonGrants | null,
    busy: ""
  });

  const level = computed<RealPersonLevel>(() => library.value?.level ?? "只能用");
  const canUpload = computed(() => library.value?.canUpload ?? false);
  const canManage = computed(() => library.value?.canManage ?? false);
  const people = computed(() => library.value?.people ?? []);
  const shown = computed(() => people.value.filter(person => matchesPerson(person, query.value)));
  const current = computed(() => people.value.find(person => person.id === openId.value) ?? null);

  async function load() {
    loadState.value = "loading";
    try {
      library.value = await getRealPersonLibrary();
      loadState.value = "ready";
    } catch (error) {
      loadError.value = realPersonError(error);
      loadState.value = "error";
    }
  }

  function replacePerson(next: RealPerson) {
    const lib = library.value;
    if (!lib) return;
    const i = lib.people.findIndex(person => person.id === next.id);
    if (i >= 0) lib.people.splice(i, 1, next);
    else lib.people.push(next);
  }

  function openCreate() {
    if (!canUpload.value) return;
    Object.assign(personForm, { visible: true, id: "", name: "", note: "", consent: false, consentNote: "" });
  }

  function openEdit(person: RealPerson) {
    if (!canUpload.value) return;
    Object.assign(personForm, {
      visible: true,
      id: person.id,
      name: person.name,
      note: person.note ?? "",
      consent: true,
      consentNote: person.consentNote ?? ""
    });
  }

  async function savePerson() {
    if (saving.value) return;
    if (!personForm.name.trim()) return void ElMessage.warning("请填写名字。");
    if (!personForm.consent) return void ElMessage.warning("要先确认本人同意用他的脸。");
    saving.value = true;
    try {
      const data = {
        name: personForm.name,
        note: personForm.note,
        consent: personForm.consent,
        consentNote: personForm.consentNote
      };
      const saved = personForm.id ? await updateRealPerson(personForm.id, data) : await createRealPerson(data);
      replacePerson(saved);
      personForm.visible = false;
      ElMessage.success(personForm.id ? "资料改好了" : `「${saved.name}」放进真人库了，接着传几张照片`);
      if (!personForm.id) openDetail(saved);
    } catch (error) {
      ElMessage.error(realPersonError(error));
    } finally {
      saving.value = false;
    }
  }

  async function removePerson(person: RealPerson) {
    if (!canManage.value || saving.value) return;
    try {
      await ElMessageBox.confirm(
        `确认把「${person.name}」从真人库删掉？他的 ${person.photos.length} 张照片会一起删掉，删了找不回来。已经放进项目里的照片不受影响。`,
        "删掉这个人",
        { confirmButtonText: "删掉", cancelButtonText: "取消", type: "warning" }
      );
    } catch {
      return;
    }
    saving.value = true;
    try {
      await deleteRealPerson(person.id);
      person.photos.forEach(photo => forgetPhoto(photo.id));
      if (library.value) library.value.people = library.value.people.filter(item => item.id !== person.id);
      if (openId.value === person.id) openId.value = "";
      ElMessage.success(`「${person.name}」删掉了`);
    } catch (error) {
      ElMessage.error(realPersonError(error));
    } finally {
      saving.value = false;
    }
  }

  function openDetail(person: RealPerson) {
    openId.value = person.id;
    uploadAngle.value = nextAngle(person.photos);
  }

  /** 传几张照片：一张一张传（照片一次、缩略图一次），传成一张摆上一张 */
  async function uploadFiles(person: RealPerson, files: File[]) {
    if (!canUpload.value || uploading.total) return;
    const room = PHOTOS_PER_PERSON - person.photos.length;
    if (room <= 0) return void ElMessage.warning(`一个人最多放 ${PHOTOS_PER_PERSON} 张照片，先删掉几张不用的。`);
    const list = files.slice(0, room);
    if (files.length > room) ElMessage.warning(`只放得下 ${room} 张，先传前 ${room} 张。`);
    uploading.done = 0;
    uploading.total = list.length;
    const angle = uploadAngle.value;
    try {
      for (const file of list) {
        try {
          const ready = await preparePhoto(file);
          const photo = await uploadRealPersonPhoto(person.id, ready.file, angle, ready.width, ready.height);
          if (ready.thumb) await uploadRealPersonThumb(photo.id, ready.thumb).catch(() => {});
          person.photos.push(photo);
        } catch (error) {
          ElMessage.error(`「${file.name}」没传上：${realPersonError(error)}`);
        }
        uploading.done += 1;
      }
      uploadAngle.value = nextAngle(person.photos);
    } finally {
      uploading.done = 0;
      uploading.total = 0;
    }
  }

  async function changeAngle(person: RealPerson, photo: RealPersonPhoto, angle: RealPersonAngle) {
    if (!photo.canEdit || photo.angle === angle) return;
    try {
      const saved = await updateRealPersonPhoto(photo.id, angle);
      const i = person.photos.findIndex(item => item.id === photo.id);
      if (i >= 0) person.photos.splice(i, 1, saved);
    } catch (error) {
      ElMessage.error(realPersonError(error));
    }
  }

  async function removePhoto(person: RealPerson, photo: RealPersonPhoto) {
    if (!photo.canEdit) return;
    try {
      await ElMessageBox.confirm("确认删掉这张照片？删了找不回来。", "删照片", {
        confirmButtonText: "删掉",
        cancelButtonText: "取消",
        type: "warning"
      });
    } catch {
      return;
    }
    try {
      await deleteRealPersonPhoto(photo.id);
      forgetPhoto(photo.id);
      person.photos = person.photos.filter(item => item.id !== photo.id);
    } catch (error) {
      ElMessage.error(realPersonError(error));
    }
  }

  async function openGrants() {
    if (!canManage.value) return;
    grants.visible = true;
    grants.loading = true;
    grants.error = "";
    try {
      grants.data = await getRealPersonGrants();
    } catch (error) {
      grants.error = realPersonError(error);
    } finally {
      grants.loading = false;
    }
  }

  async function saveGrant(member: RealPersonGrantMember, next: RealPersonLevel) {
    if (member.isOwner || member.level === next || grants.busy) return;
    grants.busy = member.username;
    try {
      const saved = await saveRealPersonGrant(member.username, next);
      Object.assign(member, saved);
      ElMessage.success(`「${member.displayName}」改成「${next}」了`);
    } catch (error) {
      ElMessage.error(realPersonError(error));
    } finally {
      grants.busy = "";
    }
  }

  return {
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
  };
}
