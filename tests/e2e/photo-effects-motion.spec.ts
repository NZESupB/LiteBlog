import { test, expect, type Page } from '@playwright/test'

async function login(page: Page) {
  await page.goto('/#/login')
  await page.getByLabel('登录账号', { exact: true }).fill('user1')
  await page.getByLabel('密码', { exact: true }).fill('pass1')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('button', { name: '账号菜单' })).toBeVisible()
}

async function ensureGalleryPhoto(page: Page) {
  await page.goto('/#/gallery')
  const effectsBtn = page.getByRole('button', { name: '照片特效' })
  if ((await effectsBtn.count()) > 0) return
  await page.goto('/#/')
  await page.locator('.journal-heading-actions button').click()
  await expect(page.getByRole('dialog', { name: '写日常', exact: true })).toBeVisible()
  await page.getByLabel('动态正文').fill('照片特效自动旋转与非线性动效回归测试')
  await page.locator('.album-input').setInputFiles('public/images/journal-cover.jpg')
  await expect(page.locator('.preview-item .upload-badge')).toBeVisible()
  await page.getByRole('button', { name: '发布', exact: true }).click()
  await expect(page.locator('.composer-overlay')).toHaveCount(0)
  await page.goto('/#/gallery')
}

test('照片特效默认自动旋转，旋转中可点开灯箱，关闭后继续旋转', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await login(page)
  await ensureGalleryPhoto(page)

  await page.getByRole('button', { name: '照片特效' }).click()
  const dialog = page.getByRole('dialog', { name: '照片特效', exact: true })
  await expect(dialog).toBeVisible()

  const spinBtn = dialog.getByRole('button', { name: '暂停旋转' })
  await expect(spinBtn).toBeVisible()
  await expect(spinBtn).toHaveAttribute('aria-pressed', 'true')

  // 切换布局保持自动旋转
  await dialog.getByRole('button', { name: '星河' }).click()
  await expect(spinBtn).toHaveAttribute('aria-pressed', 'true')

  // 旋转中直接点击画布中的照片打开灯箱
  const canvas = dialog.locator('canvas')
  await expect(canvas).toBeVisible()
  const box = await canvas.boundingBox()
  expect(box).not.toBeNull()
  const probes = [
    [0.5, 0.5],
    [0.5, 0.44],
    [0.5, 0.56],
    [0.44, 0.5],
    [0.56, 0.5],
    [0.46, 0.46],
    [0.54, 0.54],
  ]
  let opened = false
  for (const [rx, ry] of probes) {
    await page.mouse.click(box!.x + box!.width * rx, box!.y + box!.height * ry)
    try {
      await expect(page.locator('#lightbox')).toBeVisible({ timeout: 600 })
      opened = true
      break
    } catch {
      // 若此时该照片恰好转离当前采样点，继续尝试邻近点
    }
  }
  expect(opened).toBe(true)
  await expect(page.locator('#lightboxImg')).toBeVisible()

  // 关闭灯箱后返回特效并保持自动旋转态
  await page.locator('#lightbox .lb-close').click()
  await expect(page.locator('#lightbox')).not.toBeVisible()
  await expect(dialog).toBeVisible()
  await expect(spinBtn).toHaveAttribute('aria-pressed', 'true')

  // 手动暂停与恢复
  await spinBtn.click()
  const resumeBtn = dialog.getByRole('button', { name: '自动旋转' })
  await expect(resumeBtn).toHaveAttribute('aria-pressed', 'false')
  await resumeBtn.click()
  await expect(spinBtn).toHaveAttribute('aria-pressed', 'true')

  await dialog.getByRole('button', { name: '返回相册' }).click()
  await expect(dialog).toHaveCount(0)
  expect(errors).toEqual([])
})
