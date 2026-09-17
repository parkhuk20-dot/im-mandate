// iM뱅크 심볼(M 스우시) 근사 SVG. 실제 브랜드 자산이 아닌 재현입니다.
export function ImMark({ size = 24, color }: { size?: number; color?: string }) {
  const id = 'imm' + size + (color ? 'c' : 'g');
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      {!color && (
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#2ec8a0" />
            <stop offset="1" stopColor="#0f6b52" />
          </linearGradient>
        </defs>
      )}
      <path d="M7 26 V13.5 a4.6 4.6 0 0 1 9.2 0 V22" stroke={color ?? `url(#${id})`} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 26 V11 a4.6 4.6 0 0 1 9.2 0 V26" stroke={color ?? `url(#${id})`} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// 계좌·가맹점 원형 아바타 (민트 원 + 흰 M).
export function ImAvatar({ size = 42 }: { size?: number }) {
  return (
    <span className="im-avatar" style={{ width: size, height: size }}>
      <ImMark size={size * 0.62} color="#fff" />
    </span>
  );
}
