// 把测试中的 `aurabot` 导入映射到本地最小 Schema shim。
// 安装到 AuraBot 时不需要此文件，也不应携带 node_modules/aurabot 副本。
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'aurabot') {
    return {
      url: new URL('./schema-shim.mjs', import.meta.url).href,
      shortCircuit: true,
    }
  }
  return nextResolve(specifier, context)
}
