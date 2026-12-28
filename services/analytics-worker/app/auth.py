from dataclasses import dataclass
import jwt
from fastapi import Depends, HTTPException, Request, status


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    email: str
    name: str


def verify_jwt_token(token: str, secret: str) -> AuthenticatedUser:
    try:
        payload = jwt.decode(token, secret, algorithms=["HS256"])
        sub = payload.get("sub")
        email = payload.get("email")
        name = payload.get("name")
        if not isinstance(sub, str) or not isinstance(email, str):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Payload JWT incompleto",
            )
        return AuthenticatedUser(user_id=sub, email=email, name=str(name or ""))
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token JWT invalido o expirado",
        ) from exc


def get_current_user(request: Request) -> AuthenticatedUser:
    auth_header = request.headers.get("Authorization", "")
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Cabecera Authorization Bearer requerida",
        )
    raw_token = auth_header.removeprefix("Bearer ").strip()
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token vacio",
        )
    secret: str = request.app.state.settings.jwt_secret
    return verify_jwt_token(raw_token, secret)
