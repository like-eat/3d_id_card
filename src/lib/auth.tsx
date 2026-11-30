import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { cloud } from './cloud'

export type Session = NonNullable<Awaited<ReturnType<typeof cloud.auth.getSession>>['data']>

export interface UserProfile {
  user_id: string
  email: string | null
  display_name: string | null
  role: 'user' | 'admin'
  status: 'active' | 'banned'
  ban_reason: string | null
  banned_at: string | null
  last_seen_at: string
  created_at: string
}

interface AuthState {
  session: Session | null
  profile: UserProfile | null
  isAdmin: boolean
  isBanned: boolean
  profileSchemaReady: boolean
  loading: boolean
  /** 重新拉取当前用户角色与封禁态 */
  refreshProfile: () => Promise<void>
  /** 邮箱验证码登录：发送验证码 */
  sendEmailCode: (email: string) => Promise<{ ok: boolean; message?: string; isNew?: boolean }>
  /** 邮箱验证码登录：提交验证码 */
  verifyEmailCode: (code: string) => Promise<{ ok: boolean; message?: string }>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

let pendingEmailOtp: { email: string; verificationId: string; isExistingUser: boolean } | null = null

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = cloud.database as unknown as { from: (table: string) => any; rpc: (fn: string, args?: any) => any }

function extractSessionIdentity(s: Session | null): { email: string | null; name: string | null; id: string | null } {
  if (!s) return { email: null, name: null, id: null }
  const u = (s as unknown as { user?: { id?: string; email?: string; name?: string } }).user
  return {
    id: u?.id ?? null,
    email: u?.email ?? null,
    name: u?.name ?? null,
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [profileSchemaReady, setProfileSchemaReady] = useState(true)
  const [loading, setLoading] = useState(true)

  const syncProfileForSession = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null)
      return
    }
    const { email, name } = extractSessionIdentity(s)
    try {
      const { data, error } = await db.rpc('sync_my_profile', {
        p_email: email,
        p_display_name: name,
      })
      if (error) {
        // 云端尚未执行 001 SQL 迁移时，静默降级不阻塞前台使用
        setProfileSchemaReady(false)
        setProfile(null)
        return
      }
      setProfileSchemaReady(true)
      setProfile((data as UserProfile) ?? null)
    } catch {
      setProfileSchemaReady(false)
      setProfile(null)
    }
  }, [])

  const refreshProfile = useCallback(async () => {
    await syncProfileForSession(session)
  }, [session, syncProfileForSession])

  useEffect(() => {
    let cancelled = false
    async function restore() {
      const url = new URL(location.href)
      // OAuth 回调分发（provider=workbuddy）优先于路由守卫
      if (url.searchParams.has('code') || url.searchParams.has('error')) {
        const provider = url.searchParams.get('provider')
        if (provider === 'workbuddy' && typeof cloud.auth.handleWorkBuddyCallback === 'function') {
          const { data, error } = await cloud.auth.handleWorkBuddyCallback.call(cloud.auth)
          if (error && !cancelled) {
            setLoading(false)
            return
          }
          if (data) {
            for (const key of ['code', 'state', 'provider']) url.searchParams.delete(key)
            history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
          }
        }
      }
      const { data: s } = await cloud.auth.getSession()
      if (!cancelled) {
        const next = (s as Session) ?? null
        setSession(next)
        if (next) void syncProfileForSession(next)
        setLoading(false)
      }
    }
    restore()
    const unsub = cloud.auth.onAuthStateChange((event, s) => {
      if (event === 'SIGNED_OUT') {
        setSession(null)
        setProfile(null)
      } else if (s) {
        const next = s as Session
        setSession(next)
        void syncProfileForSession(next)
      }
    })
    return () => {
      cancelled = true
      unsub?.()
    }
  }, [syncProfileForSession])

  async function sendEmailCode(email: string): Promise<{ ok: boolean; message?: string; isNew?: boolean }> {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, message: '请输入有效的邮箱地址' }
    const sent = await cloud.auth.sendOtp({ email })
    if (sent.error) return { ok: false, message: sent.error.message }
    pendingEmailOtp = {
      email,
      verificationId: sent.data.verificationId,
      isExistingUser: sent.data.isExistingUser,
    }
    return { ok: true, isNew: sent.data.isExistingUser }
  }

  async function verifyEmailCode(code: string): Promise<{ ok: boolean; message?: string }> {
    const pending = pendingEmailOtp
    if (!pending) return { ok: false, message: '请先获取验证码' }
    const completed = await cloud.auth.verifyOtp({
      email: pending.email,
      verificationId: pending.verificationId,
      isExistingUser: pending.isExistingUser,
      token: code,
    })
    if (completed.error) return { ok: false, message: completed.error.message }
    pendingEmailOtp = null
    const nextSession = completed.data ? ({ user: completed.data.user } as Session) : null
    setSession(nextSession)
    // 重新拉取一次会话，确保会话对象完整
    const { data: s } = await cloud.auth.getSession()
    const finalSession = (s as Session) ?? nextSession
    if (finalSession) {
      setSession(finalSession)
      await syncProfileForSession(finalSession)
    }
    return { ok: true }
  }

  async function signOut() {
    await cloud.auth.signOut()
    setSession(null)
    setProfile(null)
  }

  const isAdmin = profile?.role === 'admin' && profile?.status === 'active'
  const isBanned = profile?.status === 'banned'

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        isAdmin,
        isBanned,
        profileSchemaReady,
        loading,
        refreshProfile,
        sendEmailCode,
        verifyEmailCode,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用')
  return ctx
}
