import { useId, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError } from "../../api/client";
import { errorMessage } from "../../lib/errors";
import { clearInvite, pendingInvite } from "../../lib/invite";
import { MAIN, PLAIN, Screen } from "./Screen";

const MIN_PASSWORD = 15;
/** 소개 사이트의 데모 빌드. 가짜 클러스터라 아무 값으로나 들어간다. */
const DEMO = import.meta.env.MODE === "demo";

/** 설정 화면 안에서 쓰는 작은 단추 (로그인 화면의 넓은 단추와 다르다). */
const SMALL = "inline-flex h-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50";
const SMALL_MAIN = "inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50";

interface FieldProps {
  label: string;
  hint?: string;
  type?: "text" | "password";
  autoComplete: string;
  value: string;
  onChange: (v: string) => void;
}

/** 비밀번호가 보이면 뜬 눈, 가려지면 감은 눈. 윗눈꺼풀을 뒤집어 아랫눈꺼풀에 포갠다(styles.css 의 eye-*). */
function Eye({ open }: { open: boolean }) {
  return (
    <svg data-open={open} viewBox="0 0 24 24" aria-hidden className="eye size-5" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <path className="eye-lid" d="M2.5 12Q12 2 21.5 12" />
      <path d="M2.5 12Q12 22 21.5 12" />
      <circle className="eye-pupil" cx={12} cy={12} r={2.8} />
      <path className="eye-lash" d="M5.6 15.2L4 17.4M12 17.4V20M18.4 15.2L20 17.4" />
    </svg>
  );
}

function Field({ label, hint, type = "password", autoComplete, value, onChange }: FieldProps) {
  const [shown, setShown] = useState(false);
  const id = useId();
  const secret = type === "password";
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <div className="relative mt-1.5 in-data-stage:mt-2">
        <input
          id={id}
          aria-describedby={hint ? `${id}-hint` : undefined}
          type={secret && shown ? "text" : type}
          autoComplete={autoComplete}
          autoCapitalize="none"
          spellCheck={false}
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`block h-10 w-full rounded-md border border-line-strong bg-surface pl-3 text-sm font-normal text-ink shadow-xs focus-visible:border-ink-3 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ink/10 in-data-stage:h-12 in-data-stage:rounded-lg in-data-stage:border-white/30 in-data-stage:bg-black/30 in-data-stage:pl-4 in-data-stage:text-base in-data-stage:hover:border-white/45 in-data-stage:focus-visible:border-white/70 in-data-stage:2xl:h-14 ${secret ? "pr-12 in-data-stage:pr-14" : "pr-3 in-data-stage:pr-4"}`}
        />
        {secret ? (
          <button
            type="button"
            aria-label={`${label} ${shown ? "숨기기" : "보기"}`}
            title={shown ? "숨기기" : "보기"}
            onClick={() => setShown(!shown)}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-md text-ink-3 transition-colors hover:text-ink focus-visible:text-ink focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-current in-data-stage:w-13"
          >
            <Eye open={shown} />
          </button>
        ) : null}
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-ink-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** 새 비밀번호를 두 번 받는 폼. 규칙의 판단은 서버가 하고, 여기서는 뻔한 실수만 먼저 알려 준다. */
function usePassword() {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const problem = () => {
    if ([...password.normalize("NFC")].length < MIN_PASSWORD) return `비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.`;
    return password === again ? "" : "두 비밀번호가 다릅니다.";
  };
  const fields = (
    <>
      <Field label="새 비밀번호" hint={`${MIN_PASSWORD}자 이상. 기억하기 쉬운 긴 문장도 좋습니다.`} autoComplete="new-password" value={password} onChange={setPassword} />
      <Field label="새 비밀번호 확인" autoComplete="new-password" value={again} onChange={setAgain} />
    </>
  );
  return { password, problem, fields };
}

function useSubmit(check: () => string, work: () => Promise<void>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problem = check();
    setError(problem);
    if (problem || busy) return;
    setBusy(true);
    work().then(onDone, (err: unknown) => {
      setError(errorMessage(err));
      setBusy(false);
    });
  };
  return { busy, error, submit };
}

function Failure({ text }: { text: string }): ReactNode {
  return text ? (
    <p role="alert" className="text-sm font-semibold text-st-error">
      {text}
    </p>
  ) : null;
}

function Login() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  // 보던 화면으로 돌아오고, 전에 거부된 응답이 남지 않게 새로 연다.
  const form = useSubmit(() => "", () => api.localAuth("login", { login, password }), () => window.location.reload());
  return (
    <Screen text={DEMO ? "가짜 클러스터를 둘러보는 데모입니다." : "클러스터를 보려면 로그인하세요."}>
      {DEMO ? (
        <div role="note" className="mt-6 rounded-lg border border-white/20 bg-white/5 px-4 py-3 text-sm leading-relaxed text-ink-2">
          <p className="font-semibold text-ink">아무 값이나 입력하면 들어갑니다.</p>
          <p className="mt-0.5">예: 아이디 demo, 비밀번호 demo. 입력한 값은 서버로 보내지 않지만, 실제로 쓰는 비밀번호는 넣지 마세요.</p>
        </div>
      ) : null}
      <form onSubmit={form.submit} className="mt-8 flex flex-col gap-5">
        <Field label="아이디" type="text" autoComplete="username" value={login} onChange={setLogin} />
        <Field label="비밀번호" autoComplete="current-password" value={password} onChange={setPassword} />
        <Failure text={form.error} />
        <button type="submit" disabled={form.busy} className={`${MAIN} mt-1`}>
          로그인
        </button>
      </form>
      {DEMO ? null : <p className="mt-5 text-sm leading-relaxed text-balance text-ink-3">비밀번호를 잊었으면 관리자에게 새 초대 링크를 요청하세요.</p>}
    </Screen>
  );
}

function Setup({ token, onCancel }: { token: string; onCancel: () => void }) {
  const [login, setLogin] = useState("");
  const next = usePassword();
  const form = useSubmit(
    next.problem,
    async () => {
      try {
        await api.localAuth("setup", { token, login, password: next.password });
      } catch (err) {
        if (err instanceof ApiError && err.isNotFound) throw new ApiError(404, "not_found", "쓸 수 없는 초대입니다. 관리자에게 새 링크를 요청하세요.");
        throw err;
      }
    },
    () => {
      clearInvite();
      window.location.assign(import.meta.env.BASE_URL);
    },
  );
  return (
    <Screen title="계정 만들기" text="초대를 받았습니다. 로그인할 때 쓸 아이디와 비밀번호를 정하세요.">
      <form onSubmit={form.submit} className="mt-8 flex flex-col gap-5">
        <Field label="아이디" type="text" hint="3~64자. 영문 소문자, 숫자, . _ - @" autoComplete="username" value={login} onChange={setLogin} />
        {next.fields}
        <Failure text={form.error} />
        <button type="submit" disabled={form.busy} className={`${MAIN} mt-1`}>
          시작하기
        </button>
      </form>
      <button type="button" onClick={onCancel} className={`${PLAIN} mt-3`}>
        이미 계정이 있습니다
      </button>
    </Screen>
  );
}

/** 자체 로그인 화면. 초대 링크로 들어왔으면 계정을 만든다. */
export function LocalAuth() {
  const [token, setToken] = useState(pendingInvite);
  if (!token) return <Login />;
  return (
    <Setup
      token={token}
      onCancel={() => {
        clearInvite();
        setToken(null);
      }}
    />
  );
}

/** 설정 화면의 비밀번호 바꾸기. */
export function PasswordForm({ login, onDone, onCancel }: { login: string; onDone: () => void; onCancel: () => void }) {
  const [current, setCurrent] = useState("");
  const next = usePassword();
  const form = useSubmit(next.problem, () => api.localAuth("password", { current, password: next.password }), onDone);
  return (
    <form onSubmit={form.submit} aria-label="비밀번호 바꾸기">
      {/* 비밀번호 관리자가 어느 계정의 비밀번호인지 알 수 있게 한다. */}
      <input type="text" name="username" autoComplete="username" value={login} readOnly hidden />
      <div className="grid gap-x-6 gap-y-3 px-5 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,360px)]">
        <div className="min-w-0">
          <p className="text-sm font-bold text-ink">비밀번호 바꾸기</p>
          <p className="mt-0.5 text-xs leading-5 text-ink-3">바꾸면 다른 브라우저에서는 모두 로그아웃됩니다.</p>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Field label="현재 비밀번호" autoComplete="current-password" value={current} onChange={setCurrent} />
          {next.fields}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
        <div className="mr-auto min-w-0">
          <Failure text={form.error} />
        </div>
        <button type="button" onClick={onCancel} className={SMALL}>
          취소
        </button>
        <button type="submit" disabled={form.busy} className={SMALL_MAIN}>
          바꾸기
        </button>
      </div>
    </form>
  );
}
