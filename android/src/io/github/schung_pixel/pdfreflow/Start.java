package io.github.schung_pixel.pdfreflow;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

// 홈 화면 아이콘(activity-alias)이 거치는 입구. 본 화면을 따로 열고 바로 사라진다.
// 아이콘을 바꾸면 그 alias를 끄는데, 본 화면이 alias로 열려 있으면 안드로이드가 함께 닫는다.
public class Start extends Activity {
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finish();
    }
}
