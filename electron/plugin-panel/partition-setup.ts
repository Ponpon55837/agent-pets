// 每個分割區只註冊一次 protocol；Electron 對同一個 scheme 的第二次註冊會丟錯。只有註冊前（setProxy）失敗才允許重試。
export class PluginPartitionSetup {
  private readonly setups = new Map<string, Promise<void>>()
  private readonly registered = new Set<string>()

  run(partition: string, configure: (markRegistered: () => void) => Promise<void>): Promise<void> {
    const existing = this.setups.get(partition)
    if (existing) return existing
    const setup = configure(() => { this.registered.add(partition) })
    this.setups.set(partition, setup)
    setup.catch(() => {
      if (this.setups.get(partition) === setup && !this.registered.has(partition)) this.setups.delete(partition)
    })
    return setup
  }
}
