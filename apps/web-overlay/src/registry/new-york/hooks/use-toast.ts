"use client"

// 全站只允许一份 toast 状态仓库：根布局的 <Toaster /> 订阅
// "@/components/ui/use-toast"。此前本文件是 registry 自带的一份独立实现，
// 21 个文件（多为 admin 页）从这里导入 toast，派发的 toast 永远渲染不出来
// （2026-12-05 gate1 集成 E2E 实证：sitelist 缺必填字段提示不可见）。
// 改为转出同一仓库，导入路径不变、状态合一。
export { useToast, toast, reducer } from "@/components/ui/use-toast"
