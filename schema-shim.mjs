// 仅供本地测试使用的最小 Schema 兼容层。
// 运行时由 AuraBot 宿主把 `aurabot` 映射到内置 SDK，这里不需要真实 SDK。
function field() {
  return {
    defaultValue: undefined,
    default(value) {
      this.defaultValue = value
      return this
    },
    min(value) {
      this.minValue = value
      return this
    },
    max(value) {
      this.maxValue = value
      return this
    },
    title(value) {
      this.titleValue = value
      return this
    },
    description(value) {
      this.descriptionValue = value
      return this
    },
  }
}

export const Schema = {
  boolean: () => field(),
  number: () => field(),
  string: () => field(),
  union: (values) => Object.assign(field(), { values }),
  object: (fields) => ({ type: 'object', dict: fields, fields }),
}

export default { Schema }
