import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

/**
 * 合并 Tailwind 类名：clsx 拼接后 twMerge 去冲突类。
 * @param inputs 类名输入（字符串、数组或条件对象）
 * @returns 合并后的类名字符串
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
