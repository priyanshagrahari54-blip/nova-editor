export type HistorySource = 'user' | 'ai' | 'system'

export type HistoryEntry<T> = {
  id: string
  name: string
  description: string
  timestamp: number
  source: HistorySource
  before: T
  after: T
  /** Consecutive edits with the same key can be coalesced into one history entry. */
  coalesceKey?: string
}

export type HistoryOptions = {
  maxEntries?: number
}

export type HistorySnapshot<T> = {
  undoStack: HistoryEntry<T>[]
  redoStack: HistoryEntry<T>[]
  currentState: T
  nextId: number
}

/**
 * Bounded, non-destructive edit history.
 *
 * The manager owns cloned snapshots, so callers cannot mutate stored history
 * by changing an object returned from getState() or the history getters.
 */
export class HistoryManager<T> {
  private undoStack: HistoryEntry<T>[] = []
  private redoStack: HistoryEntry<T>[] = []
  private currentState: T
  private readonly maxEntries: number
  private nextId = 1

  constructor(initialState: T, options: HistoryOptions = {}) {
    this.currentState = this.clone(initialState)
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 100))
  }

  private clone<U>(value: U): U {
    return structuredClone(value)
  }

  getState(): T {
    return this.clone(this.currentState)
  }

  canUndo(): boolean {
    return this.undoStack.length > 0
  }

  canRedo(): boolean {
    return this.redoStack.length > 0
  }

  getUndoCount(): number {
    return this.undoStack.length
  }

  getRedoCount(): number {
    return this.redoStack.length
  }

  getEntries(): HistoryEntry<T>[] {
    return this.undoStack.map(entry => this.clone(entry))
  }

  getRedoEntries(): HistoryEntry<T>[] {
    return this.redoStack.map(entry => this.clone(entry))
  }

  record(
    name: string,
    nextState: T,
    options: {
      description?: string
      source?: HistorySource
      coalesceKey?: string
    } = {},
  ): T {
    const before = this.clone(this.currentState)
    const after = this.clone(nextState)

    let unchanged = false
    try {
      unchanged = JSON.stringify(before) === JSON.stringify(after)
    } catch {
      // structuredClone supports cyclic and BigInt-containing values even
      // though JSON serialization does not; treat those as real edits.
    }
    if (unchanged) return this.getState()

    const now = Date.now()
    const last = this.undoStack[this.undoStack.length - 1]
    const key = options.coalesceKey

    if (key && last?.coalesceKey === key) {
      last.after = after
      last.timestamp = now
      last.name = name
      last.description = options.description ?? name
      last.source = options.source ?? last.source
      this.currentState = after
      this.redoStack = []
      return this.getState()
    }

    const entry: HistoryEntry<T> = {
      id: `edit-${this.nextId++}`,
      name,
      description: options.description ?? name,
      timestamp: now,
      source: options.source ?? 'user',
      before,
      after,
      ...(key ? { coalesceKey: key } : {}),
    }

    this.undoStack.push(entry)
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.splice(0, this.undoStack.length - this.maxEntries)
    }

    this.currentState = after
    this.redoStack = []
    return this.getState()
  }

  undo(): T | null {
    const entry = this.undoStack.pop()
    if (!entry) return null

    this.redoStack.push(entry)
    this.currentState = this.clone(entry.before)
    return this.getState()
  }

  redo(): T | null {
    const entry = this.redoStack.pop()
    if (!entry) return null

    this.undoStack.push(entry)
    this.currentState = this.clone(entry.after)
    return this.getState()
  }

  reset(state: T): T {
    this.currentState = this.clone(state)
    this.undoStack = []
    this.redoStack = []
    return this.getState()
  }

  exportSnapshot(): HistorySnapshot<T> {
    return this.clone({
      undoStack: this.undoStack,
      redoStack: this.redoStack,
      currentState: this.currentState,
      nextId: this.nextId,
    })
  }

  restoreSnapshot(snapshot: HistorySnapshot<T>): T {
    // Validate and clone into temporary values first so a malformed snapshot
    // cannot partially overwrite the live history.
    if (!snapshot || typeof snapshot !== 'object' ||
        !Array.isArray(snapshot.undoStack) || !Array.isArray(snapshot.redoStack) ||
        !Number.isSafeInteger(snapshot.nextId) || snapshot.nextId < 1) {
      throw new TypeError('Invalid history snapshot.')
    }

    const isEntry = (entry: unknown): entry is HistoryEntry<T> => {
      if (!entry || typeof entry !== 'object') return false
      const value = entry as Partial<HistoryEntry<T>>
      return typeof value.id === 'string' && /^edit-[1-9]\\d*$/.test(value.id) &&
        Number.isSafeInteger(Number(value.id.slice(5))) &&
        typeof value.name === 'string' &&
        typeof value.description === 'string' &&
        typeof value.timestamp === 'number' && Number.isFinite(value.timestamp) &&
        (value.source === 'user' || value.source === 'ai' || value.source === 'system') &&
        'before' in value && 'after' in value &&
        (value.coalesceKey === undefined || typeof value.coalesceKey === 'string')
    }

    if (![...snapshot.undoStack, ...snapshot.redoStack].every(isEntry)) {
      throw new TypeError('Invalid history entry in snapshot.')
    }

    const undoStack = snapshot.undoStack.slice(-this.maxEntries).map(entry => this.clone(entry))
    const redoStack = snapshot.redoStack.slice(-this.maxEntries).map(entry => this.clone(entry))
    const currentState = this.clone(snapshot.currentState)
    const ids = [...undoStack, ...redoStack].map(entry => {
      const match = /^edit-(\\d+)$/.exec(entry.id)
      return match ? Number(match[1]) : 0
    })
    const highestId = ids.reduce((highest, id) => Number.isSafeInteger(id) ? Math.max(highest, id) : highest, 0)

    this.undoStack = undoStack
    this.redoStack = redoStack
    this.currentState = currentState
    this.nextId = Math.max(snapshot.nextId, highestId + 1)
    return this.getState()
  }
}
