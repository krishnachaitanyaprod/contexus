export const OnEvent = (config: { name: string }) => (target: object, key: string) => void [config, target, key];
export const OnJob = (config: { name: string; queue: string }) => (target: object, key: string) => void [config, target, key];
