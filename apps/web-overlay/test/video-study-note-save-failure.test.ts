/**
 * 学习笔记保存/删除假成功守卫。
 *
 * 旧 saveStudyNote 返回 void：无存储直接 return、writeRaw 的 false
 * 被丢弃（配额满不抛异常，catch 接不到）、存量损坏被 catch 吞掉；
 * 调用方无条件清输入/关弹窗/跳 Tab，失败时用户稿件被清、笔记丢失。
 * 且读走 readRaw 时 getItem 抛错与「无存量」同回 null，读失败会被
 * 当空表写入、覆盖全部存量。修复后两函数返回 boolean 如实上报。
 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  deleteStudyNote,
  listStudyNotes,
  saveStudyNote,
  type VideoStudyNote,
} from '@/lib/video-frame-clipper'

const KEY = 'devops_video_study_notes_v1'

const note: VideoStudyNote = {
  id: 'note-1',
  videoId: 'v1',
  videoTitle: '标题',
  timeSec: 10,
  userNote: '内容',
  createdAt: '2026-12-31T00:00:00.000Z',
}

class FakeStorage implements Storage {
  store: Record<string, string> = {}
  failGet = false
  failSet = false
  get length() {
    return Object.keys(this.store).length
  }
  clear() {
    this.store = {}
  }
  getItem(key: string) {
    if (this.failGet && key === KEY) throw new Error('SecurityError')
    return this.store[key] ?? null
  }
  key(index: number) {
    return Object.keys(this.store)[index] ?? null
  }
  removeItem(key: string) {
    delete this.store[key]
  }
  setItem(key: string, value: string) {
    if (this.failSet) throw new Error('QuotaExceededError')
    this.store[key] = String(value)
  }
}

function install(storage: FakeStorage | undefined) {
  if (storage) {
    ;(globalThis as { localStorage?: Storage }).localStorage = storage
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage
  }
}

afterEach(() => install(undefined))

describe('saveStudyNote/deleteStudyNote 失败如实上报', () => {
  it('正常保存返回 true 且可读回', () => {
    install(new FakeStorage())
    expect(saveStudyNote(note)).toBe(true)
    expect(listStudyNotes('v1')).toHaveLength(1)
  })

  it('无存储返回 false，不假成功', () => {
    install(undefined)
    expect(saveStudyNote(note)).toBe(false)
    expect(deleteStudyNote('note-1')).toBe(false)
  })

  it('配额满（setItem 抛错）返回 false', () => {
    const storage = new FakeStorage()
    storage.failSet = true
    install(storage)
    expect(saveStudyNote(note)).toBe(false)
  })

  it('存量 JSON 损坏返回 false 且不覆盖存量', () => {
    const storage = new FakeStorage()
    storage.store[KEY] = '{broken'
    install(storage)
    expect(saveStudyNote(note)).toBe(false)
    expect(storage.store[KEY]).toBe('{broken')
  })

  it('存量非数组返回 false 且不覆盖存量', () => {
    const storage = new FakeStorage()
    storage.store[KEY] = '{"id":"x"}'
    install(storage)
    expect(saveStudyNote(note)).toBe(false)
    expect(storage.store[KEY]).toBe('{"id":"x"}')
  })

  it('读失败返回 false，绝不当空表覆盖存量', () => {
    const storage = new FakeStorage()
    storage.store[KEY] = JSON.stringify([note])
    storage.failGet = true
    install(storage)
    expect(saveStudyNote({ ...note, id: 'note-2' })).toBe(false)
    expect(storage.store[KEY]).toBe(JSON.stringify([note]))
  })

  it('删除：正常 true、无存量 true、写失败 false', () => {
    const storage = new FakeStorage()
    install(storage)
    expect(deleteStudyNote('note-1')).toBe(true)
    expect(saveStudyNote(note)).toBe(true)
    storage.failSet = true
    expect(deleteStudyNote('note-1')).toBe(false)
    storage.failSet = false
    expect(deleteStudyNote('note-1')).toBe(true)
    expect(listStudyNotes('v1')).toHaveLength(0)
  })
})
