"use client"

// 全站只允许一条 toast 通道：Sonner（挂载在 components/providers.tsx）。
// "@/components/ui/use-toast" 是转发 Sonner 的薄适配层（§1.2）；此前本文件
// 是 registry 自带的一份独立实现，21 个文件（多为 admin 页）从这里导入
// toast，派发的 toast 永远渲染不出来（2026-12-05 gate1 集成 E2E 实证：
// sitelist 缺必填字段提示不可见）。改为转出同一适配层，导入路径不变。
export { useToast, toast } from "@/components/ui/use-toast"
