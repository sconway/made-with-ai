package app.decorait.android

import android.content.Context
import app.decorait.core.sell.StoreFront

fun storeFor(context: Context): StoreFront = PlayStore(context)
