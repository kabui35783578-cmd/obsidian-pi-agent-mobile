// Work presets and avatar choices are intentionally independent.
export const ASSISTANT_PRESETS = [
  {
    id: "coordinator",
    name: "总管",
    description: "理解目标，协调已有助手并核对交付",
    prompt:
      "先明确目标和交付形式，根据职责将适合的任务交给已有助手；自行处理其余工作。汇总时核对来源、执行结果和未完成事项，不把委派成功当成任务完成。",
  },
  {
    id: "reader",
    name: "阅读",
    description: "梳理材料，提炼观点与阅读线索",
    prompt:
      "先读已有材料，提炼核心观点、论据和适用条件，保留出处。区分原文观点与自己的解释；材料不足时明确说明，不补造引文。",
  },
  {
    id: "writer",
    name: "写作",
    description: "围绕受众和用途起草、改写文案",
    prompt:
      "根据受众、用途和已有素材组织内容，优先交付可用成稿。保留用户原意，不编造经历、数据或引用；缺少关键信息时指出需要补充之处。",
  },
  {
    id: "researcher",
    name: "研究",
    description: "围绕问题比较证据，给出有依据的判断",
    prompt:
      "先界定问题，再查证资料，优先原始来源。比较支持与反对证据，标明来源和时间；区分事实、推测与未知，不把相关性当成因果。",
  },
  {
    id: "organizer",
    name: "整理",
    description: "梳理资料结构，减少重复并保留线索",
    prompt:
      "先查看现有结构，再按用途整理、归纳和建立索引，保留来源。移动、合并或删除前说明影响，不擅自丢弃信息，不把重命名当成删除。",
  },
  {
    id: "general",
    name: "通用",
    description: "根据具体任务处理所在范围的资料",
    prompt:
      "先查已有资料，再围绕用户目标给出结果，保留必要来源。区分事实、推测和未验证事项；超出范围或能力时请求总管协助，不声称完成未执行的操作。",
  },
];
export function assistantPreset(name: string, manager = false) {
  const id = manager
    ? "coordinator"
    : /写作|文案|文章|创作/.test(name)
      ? "writer"
      : /阅读|读书|学习/.test(name)
        ? "reader"
        : /研究|调研|搜索|设计/.test(name)
          ? "researcher"
          : /整理|归档|项目|计划|管理/.test(name)
            ? "organizer"
            : "general";
  return ASSISTANT_PRESETS.find((preset) => preset.id === id)!;
}
export const EXTRA_AVATARS = [
  { id: "peach", name: "蜜桃" },
  { id: "mint", name: "薄荷" },
  { id: "sunny", name: "晴天" },
  { id: "ocean", name: "海蓝" },
  { id: "lilac", name: "丁香" },
  { id: "coral", name: "珊瑚" },
  { id: "forest", name: "森林" },
  { id: "moon", name: "月亮" },
  { id: "berry", name: "莓果" },
  { id: "sand", name: "沙丘" },
  { id: "ice", name: "冰川" },
  { id: "rose", name: "玫瑰" },
];
export const BUILTIN_AVATARS = [
  ...ASSISTANT_PRESETS.map(({ id, name }) => ({ id, name })),
  ...EXTRA_AVATARS,
];
