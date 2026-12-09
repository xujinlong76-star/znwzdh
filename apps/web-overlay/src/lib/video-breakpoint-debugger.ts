export interface DebugVariable {
  name: string
  value: any
  type: string
}

export interface DebugFrameState {
  currentLine: number
  callStack: string[]
  variables: Record<string, DebugVariable>
  output: string[]
}

export interface DebugBreakpoint {
  id: string
  lineNumber: number
  enabled: boolean
  condition?: string
  hitCount: number
}

/**
 * Parses Python / JavaScript / Shell script lines into sequential execution steps.
 */
export class InteractiveCodeDebugger {
  private sourceLines: string[] = []
  private breakpoints: Map<number, DebugBreakpoint> = new Map()
  private history: DebugFrameState[] = []
  private currentStepIndex: number = 0

  // 断点调试器的构造：载入源码并生成执行历史
  constructor(sourceCode: string = '') {
    this.loadSource(sourceCode)
  }

  // 载入源码：按行切分、清空历史并重建执行轨迹
  loadSource(sourceCode: string): void {
    this.sourceLines = sourceCode.split('\n')
    this.history = []
    this.currentStepIndex = 0
    this.buildExecutionHistory()
  }

  // 切换指定行的断点：已有则删、没有则加，返回加后是否有断点
  toggleBreakpoint(lineNumber: number, condition?: string): boolean {
    if (this.breakpoints.has(lineNumber)) {
      this.breakpoints.delete(lineNumber)
      return false
    } else {
      this.breakpoints.set(lineNumber, {
        id: `bp-${lineNumber}`,
        lineNumber,
        enabled: true,
        condition,
        hitCount: 0,
      })
      return true
    }
  }

  // 返回全部断点列表
  getBreakpoints(): DebugBreakpoint[] {
    return Array.from(this.breakpoints.values())
  }

  // 返回当前执行帧状态：无历史时返回第 1 行的初始帧
  getCurrentState(): DebugFrameState {
    if (this.history.length === 0) {
      return {
        currentLine: 1,
        callStack: ['<main>'],
        variables: {},
        output: [],
      }
    }
    return this.history[Math.min(this.currentStepIndex, this.history.length - 1)]
  }

  // 单步执行：前进一帧并返回当前帧状态
  stepOver(): DebugFrameState {
    if (this.currentStepIndex < this.history.length - 1) {
      this.currentStepIndex++
    }
    return this.getCurrentState()
  }

  // 回退一步：后退一帧并返回当前帧状态
  stepBack(): DebugFrameState {
    if (this.currentStepIndex > 0) {
      this.currentStepIndex--
    }
    return this.getCurrentState()
  }

  // 继续执行到下一个启用的断点：命中时计数加一，未命中返回末尾帧
  continueToNextBreakpoint(): { state: DebugFrameState; hitBreakpoint: boolean } {
    while (this.currentStepIndex < this.history.length - 1) {
      this.currentStepIndex++
      const cur = this.getCurrentState()
      const bp = this.breakpoints.get(cur.currentLine)
      if (bp && bp.enabled) {
        bp.hitCount++
        return { state: cur, hitBreakpoint: true }
      }
    }
    return { state: this.getCurrentState(), hitBreakpoint: false }
  }

  // 按源码行模拟执行：逐行解析赋值与打印，生成单步调试用的执行历史
  private buildExecutionHistory(): void {
    const vars: Record<string, DebugVariable> = {}
    const output: string[] = []

    this.history.push({
      currentLine: 1,
      callStack: ['<module>'],
      variables: {},
      output: [],
    })

    this.sourceLines.forEach((line, idx) => {
      const lineNum = idx + 1
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
        return
      }

      // Variable assignment parsing: var = val or let/const x = val
      const assign = trimmed.match(/^(?:let|const|var)?\s*([a-zA-Z_]\w*)\s*=\s*(.+)$/)
      if (assign) {
        const name = assign[1]
        const rawVal = assign[2].replace(/;$/, '').trim()
        let typedVal: any = rawVal
        let vType = 'string'

        if ((rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))) {
          typedVal = rawVal.slice(1, -1)
          vType = 'string'
        } else if (!isNaN(Number(rawVal))) {
          typedVal = Number(rawVal)
          vType = 'number'
        } else if (rawVal === 'true' || rawVal === 'false') {
          typedVal = rawVal === 'true'
          vType = 'boolean'
        }

        vars[name] = { name, value: typedVal, type: vType }
      }

      // Print / log parsing
      const printMatch = trimmed.match(/(?:console\.log|print)\((.*)\)/)
      if (printMatch) {
        const arg = printMatch[1].replace(/['"]/g, '').trim()
        output.push(vars[arg] ? String(vars[arg].value) : arg)
      }

      this.history.push({
        currentLine: lineNum,
        callStack: ['<main>'],
        variables: JSON.parse(JSON.stringify(vars)),
        output: [...output],
      })
    })
  }
}
