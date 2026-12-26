# 떡국 방명록 무료 배포

## 구성
- Render Free Web Service
- Supabase Free PostgreSQL
- 방명록은 Supabase에 저장되어 Render 재시작/절전 후에도 유지됩니다.

## 1. Supabase 설정
1. https://supabase.com 에서 Free 프로젝트를 생성합니다.
2. SQL Editor에서 `supabase-schema.sql` 내용을 실행합니다.
3. Project Settings → API에서 Project URL과 `service_role` 키를 복사합니다.
4. `service_role` 키는 비밀키입니다. GitHub나 브라우저에 올리지 마세요.

## 2. Render 설정
1. Render에서 New → Blueprint를 선택하고 이 GitHub 저장소를 연결합니다.
2. `SUPABASE_URL`에 Supabase Project URL을 입력합니다.
3. `SUPABASE_SERVICE_ROLE_KEY`에 Supabase service_role 키를 입력합니다.
4. 배포를 진행합니다.

Render Free 서비스는 15분간 요청이 없으면 절전되고, 다시 접속할 때 깨어나는 데 약 1분 걸릴 수 있습니다. Supabase Free 프로젝트는 1주일간 활동이 부족하면 일시 중지될 수 있습니다.
